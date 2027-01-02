import { Configuration } from '@spinajs/configuration-common';
import { DI, NewInstance } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { AsyncLocalStorage } from 'async_hooks';
import { SessionSettingsQueryBuilder } from './builders.js';
import type { OrmDriver, TransactionCallback } from './driver.js';
import { OrmException } from './exceptions.js';
import type { ITransactionContext, ITransactionLevel, ITransactionOptions } from './interfaces.js';
import { ConnectionSessionSettings } from './session-settings.js';
import type { SessionSettings } from './session-settings.js';

// db.Transaction.TurnWarnMs of a driver used without a resolved Configuration
const TURN_WARN_MS = 30000;

const TURN_WARN_TEMPLATE = 'statements on connection ${connection} have waited ${heldMs} ms for a savepoint that holds its turn at depth ${depth} (${waiting} waiting); a savepoint callback that awaits work of its enclosing transaction never ends';

/** Recorded for a write that names no table: a raw fragment, a schema statement that changes the whole connection. */
const ALL_TABLES = '*';

/**
 * What only the driver can do for its transactions: the engine primitives it implements as protected members, and the
 * open gate of a connection added at run time. `OrmDriver` builds it from its own members.
 */
export interface ITransactionHooks {
  begin(options?: ITransactionOptions): Promise<ITransactionContext>;
  commit(ctx: ITransactionContext): Promise<void>;
  rollback(ctx: ITransactionContext): Promise<void>;
  savepoint(ctx: ITransactionContext, name: string): Promise<void>;
  releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void>;
  rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void>;
  dispose(ctx: ITransactionContext): Promise<void>;
  /** `OrmDriver.ReroutesEndedTransaction`. */
  reroutesEndedTransaction(): boolean;
  /** Starts `run` in this turn on an open connection; on a deferred one once it opened, counted as use. */
  whenOpen<R>(run: () => Promise<R>): Promise<R>;
}

/**
 * The transactions of one connection. One instance per driver, held by `OrmDriver.Transactions`: its
 * AsyncLocalStorage is the ambient transaction of every async path on that connection, so a second instance
 * would hide the transaction from the statements that run in it. `D` lets an engine's subclass type its driver.
 */
@NewInstance()
export class Transactions<D extends OrmDriver = OrmDriver> {
  /**
   * Ambient transaction context. Statements executed inside a `run()` callback must run on that transaction's
   * connection.
   */
  protected readonly TransactionStorage = new AsyncLocalStorage<ITransactionContext | undefined>();

  /** The savepoint level of this async path. Entered only by a nested `run()`, so a driver that takes no savepoint never enables it. */
  private readonly LevelStorage = new AsyncLocalStorage<ITransactionLevel>();

  private _outermostQueue: Promise<unknown> = Promise.resolve();

  constructor(
    protected driver: D,
    protected hooks: ITransactionHooks,
  ) {}

  /**
   * The transaction currently in scope on this async execution path, or `undefined` outside
   * a transaction. Once its COMMIT or ROLLBACK is sent it is no longer one to join: a `transactional`
   * middleware or the unit of work opens its own; `TransactionRequired` refuses.
   */
  public get Current(): ITransactionContext | undefined {
    const ctx = this.TransactionStorage.getStore();
    return ctx?.ended === true || (ctx?.ending === true && this.hooks.reroutesEndedTransaction()) ? undefined : ctx;
  }

  /**
   * The transaction a statement issued now runs in or waits for: `Current`, and also while its COMMIT or
   * ROLLBACK is in flight. On SQL Server also once the transaction ended, so a read there is refused like every late
   * statement. A read that must see the transaction's writes routes by it.
   */
  public get InScope(): ITransactionContext | undefined {
    const ctx = this.TransactionStorage.getStore();
    return this.hooks.reroutesEndedTransaction() && ctx?.ended === true ? undefined : ctx;
  }

  /** The context this async path carries, also once its transaction ended: what an engine's statement path picks the transaction's connection by. */
  public get Ambient(): ITransactionContext | undefined {
    return this.TransactionStorage.getStore();
  }

  /** Runs `fn` with no ambient transaction, so the statements it issues take a connection of their own. */
  public outsideTransaction<R>(fn: () => R): R {
    return this.TransactionStorage.run(undefined, fn);
  }

  /**
   * Stops the transaction context for a connection that is gone. On Node 22 every enabled AsyncLocalStorage is
   * visited for each new promise of the process until it is disabled; a later transaction enables it again.
   */
  public releaseStorage(): void {
    this.TransactionStorage.disable();
    this.LevelStorage.disable();
  }

  /**
   * Runs `cb` inside a transaction and owns its whole lifecycle: commits when the callback
   * resolves, rolls back when it throws, and releases the connection exactly once either way.
   * Resolves with whatever the callback returned.
   *
   * Statements issued inside the callback run on this transaction's connection automatically —
   * the context is carried through `AsyncLocalStorage`, so nothing has to be threaded through
   * by hand.
   *
   * Calling it again while a transaction is already in scope on this async path does **not**
   * open a second, independent transaction: it takes a savepoint, so a failing nested block
   * rolls back only its own work. Savepoints taken from one level run one at a time, in call
   * order, and the level's other statements wait while one is open. Nothing a level queued runs
   * after it ends: a savepoint is released, and the transaction commits or rolls back, only once
   * the savepoints and statements of its queue ran.
   * Callbacks queued with {@link afterCommit} run after the outermost commit, before this resolves.
   * On a driver whose `supportedFeatures().concurrentTransactions` is `false`, outermost calls
   * run one at a time, in call order.
   *
   * @param cb - the transaction body
   * @param options - optional isolation level, validated against `OrmDriver.SupportedIsolationLevels`
   */
  public async run<R>(cb: TransactionCallback<R>, options?: ITransactionOptions): Promise<R> {
    if (options?.isolation && !this.driver.SupportedIsolationLevels.includes(options.isolation)) {
      throw new OrmException(`isolation level ${options.isolation} not supported by driver ${this.driver.Options.Driver}`);
    }

    const active = this.InScope;

    // already inside a transaction — nest with a savepoint rather than opening a second one
    if (active) {
      return this._nested(active, cb);
    }

    return this._outermost(cb, options);
  }

  private async _nested<R>(active: ITransactionContext, cb: TransactionCallback<R>): Promise<R> {
    const level = this._levelOf(active);
    const close = await this._openOn(level);
    if ((active.ended === true || active.ending === true) && this.hooks.reroutesEndedTransaction()) {
      // its turn came once the outermost transaction's end statement started: it runs as a call made after the end
      close();
      await this._afterEnd(active);
      return this._outermost(cb);
    }
    const inner: ITransactionLevel = { transaction: active, parent: level, held: false, waiting: [], running: new Set(), queued: [] };

    try {
      return await this.LevelStorage.run(inner, () => this._savepointScope(active, level, inner, cb));
    } finally {
      inner.ended = true;
      close();
    }
  }

  /** Waits for the turn of `level` and for the statements running there; the result ends the turn. */
  private async _openOn(level: ITransactionLevel): Promise<() => void> {
    if (level.held) await this._waitTurn(level, true);
    else level.held = true;
    // sqlite3 runs one handle's statements in parallel: one sent just before SAVEPOINT could run after it
    await Promise.allSettled(level.running);
    return () => this._passTurn(level);
  }

  private _waitTurn(level: ITransactionLevel, savepoint: boolean): Promise<void> {
    if (level.waiting.length === 0) this._watchTurn(level);
    return new Promise<void>((resolve) => level.waiting.push({ savepoint, resume: resolve }));
  }

  /** The statements queued before the next savepoint start now; that savepoint then holds the turn. */
  private _passTurn(level: ITransactionLevel): void {
    clearTimeout(level.watch);
    level.watch = undefined;
    for (let next = level.waiting.shift(); next !== undefined; next = level.waiting.shift()) {
      next.resume();
      if (next.savepoint) {
        if (level.waiting.length > 0) this._watchTurn(level);
        return;
      }
    }
    level.held = false;
  }

  /** One warning when work has waited `db.Transaction.TurnWarnMs` for the turn of `level`; the clock starts with the first waiter, not when the savepoint took the turn. */
  private _watchTurn(level: ITransactionLevel): void {
    const ms = DI.get(Configuration)?.get<number>('db.Transaction.TurnWarnMs') ?? TURN_WARN_MS;
    if (ms <= 0) return;
    level.watch = setTimeout(() => {
      let depth = 0;
      for (let up = level.parent; up !== undefined; up = up.parent) depth++;
      this.driver.Log?.warn({ connection: this.driver.Options.Name, depth, heldMs: ms, waiting: level.waiting.length }, TURN_WARN_TEMPLATE);
    }, ms);
    // a hung savepoint must not also keep a finished process alive
    level.watch.unref();
  }

  /** Until no savepoint is open on `level` and none of its statements runs or waits. */
  private async _settle(level: ITransactionLevel): Promise<void> {
    while (level.held || level.running.size > 0) {
      if (level.held) await this._waitTurn(level, false);
      // a statement the same hand-over resumed behind this waiter is tracked one reaction later
      await Promise.allSettled(level.running);
    }
  }

  /**
   * Ends `inner` in the step that found it settled: from then on its path's statements belong to the enclosing level.
   * The end statement runs on a level of its own, since sqlite sends it through executeOnDb on this path.
   */
  private async _endSavepoint(inner: ITransactionLevel, end: () => Promise<void>): Promise<void> {
    while (inner.held || inner.running.size > 0) await this._settle(inner);
    inner.ended = true;
    const closing: ITransactionLevel = { transaction: inner.transaction, held: false, waiting: [], running: new Set(), queued: [] };
    return this.LevelStorage.run(closing, end);
  }

  private async _savepointScope<R>(active: ITransactionContext, outer: ITransactionLevel, inner: ITransactionLevel, cb: TransactionCallback<R>): Promise<R> {
    const name = `sp_${++active.depth}`;
    await this.hooks.savepoint(active, name);

    // a savepoint ends with its outermost transaction: once the COMMIT or ROLLBACK was sent, its end statement could only fail or reach the wrong session
    try {
      const result = await cb(this.driver);
      await this._endSavepoint(inner, () => (active.ended === true || active.ending === true ? Promise.resolve() : this.hooks.releaseSavepoint(active, name)));
      if (outer !== active.level) for (const queued of inner.queued) outer.queued.push(queued);
      return result;
    } catch (err) {
      await this._endSavepoint(inner, () => {
        this._dropQueued(active, inner.queued);
        return active.ended === true || active.ending === true ? Promise.resolve() : this.hooks.rollbackToSavepoint(active, name);
      });
      throw err;
    }
  }

  private _dropQueued(active: ITransactionContext, dropped: readonly (() => void | Promise<void>)[]): void {
    const queue = active.afterCommit;
    if (queue === undefined) return;
    for (const cb of dropped) {
      const at = queue.lastIndexOf(cb);
      if (at !== -1) queue.splice(at, 1);
    }
  }

  /** The level a statement of this async path belongs to: its savepoint's, or the nearest enclosing one still open. */
  private _levelOf(ctx: ITransactionContext): ITransactionLevel {
    let level = this.LevelStorage.getStore();
    if (level === undefined || level.transaction !== ctx) return (ctx.level ??= { transaction: ctx, held: false, waiting: [], running: new Set(), queued: [] });
    while (level.ended === true && level.parent !== undefined) level = level.parent;
    return level;
  }

  /** Runs a statement of `ctx` once no savepoint is open on its level, and tracks it until it settles. */
  private _inTurn<R>(ctx: ITransactionContext, run: () => Promise<R>): Promise<R> {
    const level = this._levelOf(ctx);
    return level.held ? this._waitTurn(level, false).then(() => this._afterTurn(ctx, level, run)) : this._afterTurn(ctx, level, run);
  }

  /** A statement that reaches its turn once its transaction ended, or while its COMMIT or ROLLBACK is in flight, is late. */
  private _afterTurn<R>(ctx: ITransactionContext, level: ITransactionLevel, run: () => Promise<R>): Promise<R> {
    const reroutes = this.hooks.reroutesEndedTransaction();
    if (ctx.ended !== true && (ctx.ending !== true || !reroutes)) return this._track(level, run);
    if (!reroutes) return run();
    const outside = () => this.outsideTransaction(() => this.withSessionSettings(run));
    // Run once the end settled: a write committed on its own while a ROLLBACK is in flight would otherwise queue its
    // afterCommit callbacks on the transaction, and the rollback would drop them.
    return ctx.ended === true || ctx.end === undefined ? outside() : ctx.end.then(outside);
  }

  private _afterEnd(ctx: ITransactionContext): Promise<void> {
    return ctx.ended === true || ctx.end === undefined ? Promise.resolve() : ctx.end;
  }

  private _track<R>(level: ITransactionLevel, run: () => Promise<R>): Promise<R> {
    const running = run();
    const settled: Promise<unknown> = running.then(
      () => level.running.delete(settled),
      () => level.running.delete(settled),
    );
    level.running.add(settled);
    return running;
  }

  /** Nothing that entered the turn queue of `ctx` may run after its COMMIT or ROLLBACK: it runs first, and `end` starts in the step that found the queue empty. */
  private async _drainTransaction(ctx: ITransactionContext, end: () => Promise<void>): Promise<void> {
    const level = ctx.level;
    while (level !== undefined && (level.held || level.running.size > 0)) await this._settle(level);
    return end();
  }

  private _outermost<R>(cb: TransactionCallback<R>, options?: ITransactionOptions, settings?: SessionSettings): Promise<R> {
    return this.hooks.whenOpen(() => this._outermostOpen(cb, options, settings));
  }

  private async _outermostOpen<R>(cb: TransactionCallback<R>, options?: ITransactionOptions, settings?: SessionSettings): Promise<R> {
    const run = () => this._runOutermost(cb, options, settings);
    // The queue slot is released before the afterCommit callbacks run, so a callback can open a
    // transaction of its own instead of waiting for the slot its own transaction still holds.
    const { result, afterCommit } = this.driver.supportedFeatures().concurrentTransactions === false ? await this._enqueueOutermost(run) : await run();

    await this._runAfterCommit(afterCommit);
    return result;
  }

  /** The merged {@link ConnectionSessionSettings} of the current async path, later providers winning; `undefined` when none apply. A result cache keys on them. */
  public sessionSettings(): Promise<SessionSettings | undefined> {
    return this._mergeSessionSettings(this._sessionSettingsProviders());
  }

  private _sessionSettingsProviders(): ConnectionSessionSettings[] {
    // Drivers built outside DI (test doubles) have no container until resolve() runs.
    return this.driver.Container?.resolve(Array.ofType(ConnectionSessionSettings)) ?? [];
  }

  private async _mergeSessionSettings(providers: readonly ConnectionSessionSettings[]): Promise<SessionSettings | undefined> {
    const merged: Record<string, string> = {};
    for (const p of providers) Object.assign(merged, (await p.settings(this.driver)) ?? {});
    return Object.keys(merged).length === 0 ? undefined : merged;
  }

  /**
   * Drivers route every statement through this. Inside a transaction a statement waits while a savepoint is open on its
   * level. Outside one, statements that carry session settings run in a transaction of their own: the settings are
   * transaction-local, so they never stay on a pooled connection. Without providers and without an open savepoint `run`
   * starts synchronously, so a driver's own statement ordering is unchanged. A connection added at run time opens here first.
   */
  public withSessionSettings<R>(run: () => Promise<R>): Promise<R> {
    return this.hooks.whenOpen(() => this._withSettings(run));
  }

  private _withSettings<R>(run: () => Promise<R>): Promise<R> {
    const active = this.InScope;
    if (active !== undefined) return this._inTurn(active, run);
    const providers = this._sessionSettingsProviders();
    if (providers.length === 0) return run();
    return this._mergeSessionSettings(providers).then((settings) => (settings === undefined ? run() : this._outermost(run, undefined, settings)));
  }

  private _enqueueOutermost<T>(run: () => Promise<T>): Promise<T> {
    const turn = this._outermostQueue.then(run);
    this._outermostQueue = turn.catch(() => undefined);
    return turn;
  }

  private async _runOutermost<R>(cb: TransactionCallback<R>, options?: ITransactionOptions, known?: SessionSettings): Promise<{ result: R; afterCommit: (() => void | Promise<void>)[] }> {
    // Computed before BEGIN: a provider may run queries of its own, which must not wait for this transaction's connection.
    const settings = known ?? (await this.sessionSettings());
    const apply = settings === undefined ? undefined : this.driver.Container.resolve(SessionSettingsQueryBuilder, [this.driver, settings]);
    // A dialect without session settings throws here, before a transaction is opened for nothing.
    apply?.toDB();

    const ctx = await this.hooks.begin(options);
    ctx.depth = 0;
    let markEnded: () => void = () => undefined;
    ctx.end = new Promise<void>((resolve) => (markEnded = resolve));

    let result: R;
    try {
      result = await this.TransactionStorage.run(ctx, async () => {
        if (apply !== undefined) await this.driver.execute(apply);
        return cb(this.driver);
      });
      await this._drainTransaction(ctx, () => {
        ctx.ending = true;
        return this.hooks.commit(ctx);
      });
    } catch (err) {
      // swallow a rollback failure so it cannot mask whatever actually went wrong
      await this._drainTransaction(ctx, () => {
        ctx.ending = true;
        return this.hooks.rollback(ctx).catch(() => undefined);
      });
      throw err;
    } finally {
      // set only after dispose: orm-mysql's _dispose reads `ended` as "COMMIT or ROLLBACK answered" and restores
      // autocommit only then; `ending` already re-routes late work while _dispose runs
      try {
        await this.hooks.dispose(ctx);
      } finally {
        ctx.ended = true;
        markEnded();
      }
    }

    return { result, afterCommit: ctx.afterCommit ?? [] };
  }

  public assertInTransaction(operation: string): void {
    if (!this.Current) {
      throw new InvalidOperation(`${operation} must run inside a transaction`);
    }
  }

  /**
   * Inside a transaction, keeps other writers off `table` until it ends; readers go on.
   * An engine implements it in its subclass; the default throws `NotSupported`.
   */
  public async lockTableShared(table: string): Promise<void> {
    throw new NotSupported(`driver ${this.driver.Options.Driver} cannot lock table ${table}`);
  }

  /**
   * Until the outermost transaction ends, a statement that waits longer than `seconds` for one lock fails with `LockTimeout`.
   * `seconds` must be above 0; 0 means no limit on PostgreSQL.
   * Does nothing on an engine that cannot limit the wait for one transaction only: the limit of its session stays.
   */
  public async limitLockWait(_seconds: number): Promise<void> {
    this.assertInTransaction('limitLockWait');
  }

  /** A transaction in which a schema change may rebuild a table other tables reference; a plain transaction unless an engine's subclass says otherwise. */
  public schemaChange<R>(run: () => Promise<R>): Promise<R> {
    return this.driver.transaction(() => run());
  }

  /**
   * Runs `cb` after the outermost transaction in scope commits, or at once when none is open.
   * Queued callbacks run in registration order once the connection is released, before
   * `run()` resolves. A rollback drops what was queued inside the part it rolls back:
   * everything for the outermost transaction, what was queued inside the savepoint for a
   * savepoint. A callback that throws is logged and never rethrown.
   */
  public async afterCommit(cb: () => void | Promise<void>): Promise<void> {
    const active = this.InScope;

    if (!active) {
      await this._runAfterCommit([cb]);
      return;
    }

    (active.afterCommit ??= []).push(cb);
    const level = this._levelOf(active);
    if (level !== active.level) level.queued.push(cb);
  }

  /**
   * Adds what a write changed to the written tables of the transaction in scope; outside one it does nothing. The
   * builders call it for every write they execute.
   */
  public recordWrite(tables: readonly string[] | 'all'): void {
    const active = this.TransactionStorage.getStore();
    if (active === undefined) {
      return;
    }

    const written = (active.WrittenTables ??= []);
    if (tables === 'all') {
      written.push(ALL_TABLES);
    } else {
      written.push(...tables.map((t) => t.toLowerCase()));
    }
  }

  /**
   * The tables the transaction in scope has written, lower-cased, in first-write order; `'all'` once a write named no
   * table; `undefined` outside a transaction. A table stays listed after the savepoint that wrote it rolled back.
   */
  public writtenTables(): string[] | 'all' | undefined {
    const active = this.TransactionStorage.getStore();
    if (active === undefined) {
      return undefined;
    }

    const written = active.WrittenTables ?? [];
    return written.includes(ALL_TABLES) ? 'all' : [...new Set(written)];
  }

  private async _runAfterCommit(callbacks: readonly (() => void | Promise<void>)[]): Promise<void> {
    for (const cb of callbacks) {
      try {
        await cb();
      } catch (err) {
        this.driver.Log?.error({ error: err, connection: this.driver.Options.Name }, 'afterCommit callback on connection ${connection} failed');
      }
    }
  }
}
