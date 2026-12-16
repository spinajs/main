import { Log } from '@spinajs/log-common';
import { Configuration } from '@spinajs/configuration-common';
/* eslint-disable prettier/prettier */
import { ModelToSqlConverter, NowExpression, ObjectToSqlConverter, SchemaExistsCompiler, TablesInCompiler } from './interfaces.js';
import type { IColumnDescriptor, IDriverOptions, IPoolOptions, ISupportedFeature, IsolationLevel, ITransactionContext, ITransactionLevel, ITransactionOptions } from './interfaces.js';
import { SyncService, DI, Container, Autoinject } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { UpdateQueryBuilder, SelectQueryBuilder, IndexQueryBuilder, DeleteQueryBuilder, InsertQueryBuilder, SchemaQueryBuilder, TruncateTableQueryBuilder, RawQuery, SessionSettingsQueryBuilder, SchemaExistsQueryBuilder, TablesInQueryBuilder } from './builders.js';
import type { Builder } from './builders.js';
import { ConnectionSessionSettings } from './session-settings.js';
import type { SessionSettings } from './session-settings.js';
import { Int64ValueConverter, JsonValueConverter, StandardModelToSqlConverter, StandardObjectToSqlConverter, UniversalValueConverter, UuidConverter } from './converters.js';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { OrmConnectionRemoved, OrmException, StreamNotSupported } from './exceptions.js';
import { SqlExpressions } from './expressions.js';
import { IdentifierQuoter } from './quoting.js';
import type { IntervalUnit } from './expressions.js';
import { MigrationLock, TableMigrationLock } from './migration-lock.js';
import { SchemaOperations } from './schema-operations.js';
import type { ISchemaDrop, SchemaDropResult } from './schema-operations.js';
import { TableKeyOperations } from './table-key-operations.js';
import { AsyncLocalStorage } from 'async_hooks';
import { backoffDelay, ConnectionState, delay, isRetryableErrorCode } from './resilience.js';
import type { IConnectionResilienceOptions } from './resilience.js';
import { ORM_METRIC_KEY_ACQUIRE_SECONDS, ORM_METRIC_KEY_CONNECTION_STATE, ORM_METRIC_KEY_POOL_IN_USE, ORM_METRIC_KEY_POOL_SIZE, ORM_METRIC_KEY_POOL_WAITING, ormGauge, ormHistogram, ormMetrics } from './metrics.js';
import type { IPoolMetrics } from './metrics.js';
import type { LiveForeignKey, LiveIndex } from './introspection.js';
import type { QueryPlan } from './explain/types.js';
import './hydrators.js';
import './dehydrators.js';

// Lane S imports these from '../introspection.js'; this keeps '../driver.js' valid for them too ( review 2.1 ).
export type { LiveForeignKey, LiveIndex } from './introspection.js';

/**
 * Body of a transaction. Whatever it resolves with becomes the result of `transaction()`.
 */
export type TransactionCallback<R = any> = (driver: OrmDriver) => Promise<R>;

const STATE_CHANGE_TEMPLATE = 'connection ${connection} is ${state} (was ${previousState})';
const TURN_WARN_MS = 30000;
const TURN_WARN_TEMPLATE = 'statements on connection ${connection} have waited ${heldMs} ms for a savepoint that holds its turn at depth ${depth} (${waiting} waiting); a savepoint callback that awaits work of its enclosing transaction never ends';

/** Recorded for a write that names no table: a raw fragment, a schema statement that changes the whole connection. */
const ALL_TABLES = '*';

export abstract class OrmDriver<T extends IDriverOptions = IDriverOptions> extends SyncService {
  /**
   * Connection options
   */
  public Options: T = {
    AliasSeparator: '$',
    Driver: 'unknown',
    Name: 'orm-driver',
    DefaultConnection: false,
  } as T;

  public Container: IContainer;

  @Autoinject()
  protected RootContainer: Container;

  protected Log: Log;

  /**
   * Ambient transaction context.
   *
   * Statements executed inside a `transaction()` callback must run on that transaction's
   * connection. This lives on the abstract driver — rather than being a MySQL implementation
   * detail, as it used to be — so the guarantee is part of the contract and every driver
   * inherits it.
   */
  protected TransactionStorage = new AsyncLocalStorage<ITransactionContext | undefined>();

  /** The savepoint level of this async path. Entered only by a nested `transaction()`, so a driver that takes no savepoint never enables it. */
  private readonly LevelStorage = new AsyncLocalStorage<ITransactionLevel>();

  /**
   * Isolation levels this driver honours. Empty by default: a driver that declares nothing
   * rejects every explicitly requested isolation level rather than quietly ignoring it.
   */
  public readonly SupportedIsolationLevels: IsolationLevel[] = [];

  /**
   * JSON-schema shapes for SQL types this driver hands back as something other than what
   * @spinajs/orm's shared map assumes, keyed by the same `IColumnDescriptor.Type` string.
   * Applied only to the RESPONSE schema - what a client may send is unaffected.
   *
   * Empty by default, because "how does this type arrive in JS" is a driver fact and only
   * the driver knows it: mysql2 returns DECIMAL as a string ( decimalNumbers off, so values
   * above 2^53 keep the precision DECIMAL exists for ), while tedious and sqlite return
   * numbers. Encoding any one of those answers in the shared map makes the generated
   * documentation lie for every other driver.
   */
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {};

  /** Most bound parameters one statement may carry. Drivers set their server's limit. */
  public readonly MaxBindings: number = Number.POSITIVE_INFINITY;

  /** Most rows one `INSERT … VALUES` may list. Drivers set their server's limit. */
  public readonly MaxInsertRows: number = Number.POSITIVE_INFINITY;

  /**
   * The transaction currently in scope on this async execution path, or `undefined` outside
   * a transaction. Once its COMMIT or ROLLBACK is sent it is no longer one to join: a `transactional`
   * middleware or the unit of work opens its own; `TransactionRequired` refuses.
   */
  public get CurrentTransaction(): ITransactionContext | undefined {
    const ctx = this.TransactionStorage.getStore();
    return ctx?.ended === true || (ctx?.ending === true && this.ReroutesEndedTransaction) ? undefined : ctx;
  }

  /**
   * Whether work from an ended transaction's async context may take a transaction of its own (a nested `transaction()`,
   * a statement under session settings) and run `afterCommit` callbacks at once. A driver whose client refuses a
   * request on a finished transaction (mssql) answers `false`, so that refusal stands.
   */
  protected readonly ReroutesEndedTransaction: boolean = true;

  /**
   * The transaction a statement issued now runs in or waits for: `CurrentTransaction`, and also while its COMMIT or
   * ROLLBACK is in flight. On SQL Server also once the transaction ended, so a read there is refused like every late
   * statement. A read that must see the transaction's writes routes by it.
   */
  public get TransactionInScope(): ITransactionContext | undefined {
    const ctx = this.TransactionStorage.getStore();
    return this.ReroutesEndedTransaction && ctx?.ended === true ? undefined : ctx;
  }

  private _ansiQuotedIdentifiers: boolean | undefined;

  /** Whether `"name"` is an identifier on this connection (postgres) and not a string, as in MySQL's default mode. */
  public ansiQuotedIdentifiers(): boolean {
    if (this._ansiQuotedIdentifiers === undefined) {
      // a driver built outside DI (a test double) has no container and no quoter
      const quoter = this.Container?.hasRegistered(IdentifierQuoter) ? this.Container.resolve<IdentifierQuoter>(IdentifierQuoter) : undefined;
      this._ansiQuotedIdentifiers = quoter?.quote('x').startsWith('"') === true;
    }

    return this._ansiQuotedIdentifiers;
  }

  /**
   * Plans a single read statement without running it. Optional: the slow-query capture records
   * statements of a driver without it, with no plan. Runs outside the ambient transaction, so on a
   * driver without concurrent transactions (sqlite without a read pool, PGlite) it cannot run until
   * an open transaction ends: never await it inside one. `rawSql` says whether the statement holds
   * caller-written SQL (`ExecutedStatement.rawSql`); a driver must refuse such text that
   * `isExplainable` rejects, and absent, the text counts as caller-written.
   */
  public explain?(sql: string, bindings: unknown[], rawSql?: boolean): Promise<QueryPlan>;

  /** Runs `fn` with no ambient transaction, so the statements it issues take a connection of their own. */
  protected outsideTransaction<R>(fn: () => R): R {
    return this.TransactionStorage.run(undefined, fn);
  }

  constructor(options: T) {
    super();
    this.Options = Object.assign(this.Options, options);
  }

  /**
   * Executes query on database
   *
   * @param stmt - query string or query objects that is executed in database
   * @param params - binding parameters
   * @param context - query context to optimize queries sent to DB
   */
  //public abstract execute(stmt: string | object, params: any[], context: QueryContext): Promise<any[] | any>;
  public abstract execute(builder: Builder<any>): Promise<any[] | any>;

  /**
   * The rows of one select, read from a server-side cursor. Drivers that set `supportedFeatures().streaming`
   * override it; `SelectQueryBuilder.stream()` pages by keyset on the others.
   */
  public executeStream(_builder: Builder<any>, _options: { batchSize: number }): AsyncIterable<unknown> {
    throw new StreamNotSupported(`driver ${this.Options.Driver} cannot stream rows`);
  }

  /**
   * Whether `stream()` may hold a cursor now. Not inside a transaction, whose connection the cursor would hold, and not
   * under session settings: they are transaction-local, and a cursor runs outside one.
   */
  public async canStreamNatively(): Promise<boolean> {
    const opening = this.opened();
    if (opening !== undefined) {
      await opening;
    }

    return this.supportedFeatures().streaming === true && this.TransactionInScope === undefined && (await this.sessionSettings()) === undefined;
  }

  /**
   * Whether `other` is this connection or another one of the same server under one login ( equal
   * `SharedServer`, same driver ): a statement on one can name the other's tables by its `Database`.
   */
  public sharesServerWith(other: OrmDriver): boolean {
    if (other === this) {
      return true;
    }

    return !!this.Options.SharedServer && other.Options.SharedServer === this.Options.SharedServer && other.Options.Driver === this.Options.Driver;
  }

  /**
   * Checks if database is avaible
   * @returns false if cannot reach database
   */
  public abstract ping(): Promise<boolean>;

  /**
   * Connects to database
   * @throws OrmException if can't connec to to database
   */
  public abstract connect(): Promise<OrmDriver>;

  /**
   * Disconnects from database
   */
  public abstract disconnect(): Promise<OrmDriver>;

  /**
   * Stops the driver's transaction context for a connection that is gone. On Node 22 every enabled AsyncLocalStorage is
   * visited for each new promise of the process until it is disabled; a later transaction enables it again.
   */
  public releaseTransactionStorage(): void {
    this.TransactionStorage.disable();
    this.LevelStorage.disable();
  }

  private _deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> } | undefined;

  private _opening: Promise<void> | undefined;

  private _isOpen = false;

  private _closing: Promise<void> | undefined;

  private _retired = false;

  private _inFlight = 0;

  private _lastUse = 0;

  /** Bumped by every close: an open that started before it must not mark the connection open or reset a newer open. */
  private _generation = 0;

  /**
   * Makes this a connection that opens on first use: `connect()` runs before its first statement or transaction, after
   * `prepare`, whose result is merged into `Options`. `Orm.addConnection()` calls it before it hands the driver out.
   */
  public deferConnect(prepare?: (options: IDriverOptions) => Promise<IDriverOptions>): void {
    this._deferred = { prepare };
    this._lastUse = Date.now();
  }

  /** Added at run time (`deferConnect()` was called): it opens on first use and may be closed or removed. */
  public get Deferred(): boolean {
    return this._deferred !== undefined;
  }

  /** No statement and no outermost transaction of a deferred connection is running. */
  public get Idle(): boolean {
    return this._inFlight === 0;
  }

  /** When a deferred connection was registered, or last started or finished a statement: epoch milliseconds. */
  public get LastUse(): number {
    return this._lastUse;
  }

  /** `undefined` for a connection opened at boot; otherwise settles once the pool is open. */
  protected opened(): Promise<void> | undefined {
    if (this._deferred === undefined) {
      return undefined;
    }

    if (this._retired) {
      return Promise.reject(this._removed());
    }

    this._lastUse = Date.now();
    return (this._opening ??= this._open(this._deferred));
  }

  private _removed(): OrmConnectionRemoved {
    return new OrmConnectionRemoved(`connection ${this.Options.Name} was removed; look the connection up again`, this.Options.Name);
  }

  private async _open(deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> }): Promise<void> {
    const generation = this._generation;
    try {
      await this._closing;
      if (deferred.prepare) {
        Object.assign(this.Options, await deferred.prepare(this.Options));
      }
      await this.connect();
      if (generation === this._generation) this._isOpen = true;
    } catch (err) {
      if (generation === this._generation) this._opening = undefined;
      throw err;
    }
  }

  private async _tracked<R>(run: () => Promise<R>): Promise<R> {
    const done = this.trackUse();
    try {
      return await run();
    } finally {
      done();
    }
  }

  /** Counts a long-running read (a cursor) as use of a deferred connection until the returned function is called. */
  protected trackUse(): () => void {
    if (this._deferred === undefined) return () => undefined;
    this._inFlight++;
    return () => {
      this._inFlight--;
      this._lastUse = Date.now();
    };
  }

  /**
   * Runs `run` once a deferred connection is open and counts it as use. An open connection starts `run` in this turn, as
   * a boot connection does, so statement order and savepoint turns hold.
   */
  private _whenOpen<R>(run: () => Promise<R>): Promise<R> {
    const opening = this.opened();
    if (opening === undefined) {
      return run();
    }

    // retire() may have run while this waited for the open
    return this._tracked(() => (this._isOpen ? run() : opening.then(() => (this._retired ? Promise.reject(this._removed()) : run()))));
  }

  /**
   * Closes a deferred connection nothing has used for `idleMs`; its next statement opens it again. Resolves with
   * whether it closed. A connection opened at boot is never closed here.
   */
  public async closeIfIdle(idleMs: number, now: number = Date.now()): Promise<boolean> {
    const opening = this._opening;
    if (opening === undefined || this._inFlight > 0 || now - this._lastUse < idleMs) {
      return false;
    }

    this._opening = undefined;
    this._isOpen = false;
    this._generation++;
    this._closing = opening
      .then(() => this.disconnect())
      .then(
        () => undefined,
        (err: unknown) => {
          this.Log?.warn({ error: err, connection: this.Options.Name }, 'closing the idle connection ${connection} failed');
        },
      );
    await this._closing;
    return true;
  }

  /** Ends a deferred connection for good: the pool closes and later statements on this driver are refused. */
  public async retire(): Promise<void> {
    this._retired = true;
    this._isOpen = false;
    this._generation++;
    const opening = this._opening;
    this._opening = undefined;
    await opening?.catch(() => undefined);
    await this._closing;
    await this.disconnect();
    this.releaseTransactionStorage();
    // the root container keeps every child until the child is disposed; a driver built outside DI has none
    await this.Container?.dispose();
  }

  /**
   * Get list of supported features for this connection
   */
  public abstract supportedFeatures(): ISupportedFeature;

  /**
   * The table's columns, or `null` when the table does not exist. The declared type stays non-null so that callers
   * probing a table they created compile unchanged; `Orm.reloadTableInfo()` reads a missing table from the `null`.
   */
  public abstract tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]>;

  /** The table's indexes, primary key included, sorted by name. Absent on a driver that cannot read them. */
  public tableIndexes?(name: string, schema?: string): Promise<LiveIndex[]>;

  /** Whether the schema exists on this connection; on MySQL a schema is a database, on SQLite an attached database. */
  public async schemaExists(schema: string): Promise<boolean> {
    if (!this.Container?.hasRegistered(SchemaExistsCompiler)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot tell whether a schema exists`);
    }

    const rows: unknown = await new SchemaExistsQueryBuilder(this.Container, this, schema);
    return Array.isArray(rows) && rows.length > 0;
  }

  /** Names of the tables and views in the schema, read in one statement; the connection's default schema when none is given. Empty when the schema does not exist. */
  public async tablesIn(schema?: string): Promise<ReadonlySet<string>> {
    if (!this.Container?.hasRegistered(TablesInCompiler)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot list the tables of a schema`);
    }

    const rows: unknown = await new TablesInQueryBuilder(this.Container, this, schema);
    return new Set(Array.isArray(rows) ? rows.flatMap((row: { name?: unknown } | null) => (typeof row?.name === 'string' ? [row.name] : [])) : []);
  }

  /** The schemas this connection reads, in lookup order; on PostgreSQL its search path, `public` when it names none. */
  public schemas(): string[] {
    throw new NotSupported(`driver ${this.constructor.name} cannot list the schemas it reads`);
  }

  /** `options` changed so that a connection of this driver reads `schemas`, in that order; PGlite needs `Options.Shared` in them. */
  public optionsForSchemas(_schemas: readonly string[], _options: IDriverOptions = this.Options): IDriverOptions {
    throw new NotSupported(`driver ${this.constructor.name} cannot set the schemas a connection reads`);
  }

  /** The comment of the schema; null: it has none; undefined: it does not exist. */
  public async schemaComment(schema: string): Promise<string | null | undefined> {
    return await this.schemaOperations().comment(schema);
  }

  /** Creates the schema with `comment` in one transaction, so no reader sees it without the comment; refused when it exists. */
  public async createSchema(schema: string, comment: string): Promise<void> {
    await this.schemaOperations().create(schema, comment);
  }

  /** The statement that gives the schema `comment`, for an operator to run by hand. */
  public schemaCommentStatement(schema: string, comment: string): string {
    return this.schemaOperations().commentStatement(schema, comment);
  }

  /** Why the schema cannot be a schema of its own on this database; undefined when it can. */
  public schemaNameRefusal(schema: string): string | undefined {
    return this.schemaOperations().nameRefusal(schema);
  }

  /** Drops the schema and leaves an empty one of that name whose relations refuse every statement; see `SchemaOperations.drop()`. */
  public async dropSchema(schema: string, drop: ISchemaDrop): Promise<SchemaDropResult> {
    return await this.schemaOperations().drop(schema, drop);
  }

  protected schemaOperations(): SchemaOperations {
    if (!this.Container?.hasRegistered(SchemaOperations)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot create, comment or drop schemas`);
    }

    return this.Container.resolve(SchemaOperations, [this]);
  }

  /** Drops every unique key over exactly `columns`, in that order, except the primary key and partial indexes; see `TableKeyOperations.dropUnique()`. */
  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    await this.tableKeyOperations().dropUnique(table, columns);
  }

  /** A transaction in which a schema change may rebuild a table other tables reference; a plain `transaction()` on a driver that registers no `TableKeyOperations`. */
  public schemaChangeTransaction<R>(run: () => Promise<R>): Promise<R> {
    if (!this.Container?.hasRegistered(TableKeyOperations)) return this.transaction(() => run());
    return this.tableKeyOperations().schemaChangeTransaction(run);
  }

  protected tableKeyOperations(): TableKeyOperations {
    if (!this.Container?.hasRegistered(TableKeyOperations)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot drop a unique key`);
    }

    return this.Container.resolve(TableKeyOperations, [this]);
  }

  /** The table's foreign keys, one entry per column. Absent on a driver that cannot read them. */
  public tableForeignKeys?(name: string, schema?: string): Promise<LiveForeignKey[]>;

  /** Whether the connection that runs migrations enforces foreign keys. Absent where that never stops a schema change. */
  public foreignKeysEnforced?(): Promise<boolean>;

  public resolve() {
    this.Log = DI.resolve(Log, [`orm-driver-${this.Options.Name}`]);
    this.Log.addVariable('orm-name', this.Options.Name);
    this.Log.addVariable('orm-host', this.Options.Host);
    this.Log.addVariable('orm-database', this.Options.Database);

    this.Container = this.RootContainer.child();
    this.Container.register(StandardModelToSqlConverter).as(ModelToSqlConverter);
    this.Container.register(StandardObjectToSqlConverter).as(ObjectToSqlConverter);
    this.Container.register(JsonValueConverter).as(JsonValueConverter);
    this.Container.register(UuidConverter).as(UuidConverter);
    this.Container.register(UniversalValueConverter).as(UniversalValueConverter);
    this.Container.register(Int64ValueConverter).as(Int64ValueConverter);
    this.Container.register(SqlExpressions).as(SqlExpressions);
    this.Container.register(TableMigrationLock).as(MigrationLock);
  }

  /**
   * Effective pool settings: `Pool.*` when given, then the deprecated `PoolLimit` for `Max`,
   * then the defaults. Resolved in one place so every driver agrees on what "unset" means.
   */
  protected resolvedPoolOptions(): Required<IPoolOptions> {
    const pool = this.Options.Pool ?? {};

    return {
      Min: pool.Min ?? 0,
      Max: pool.Max ?? this.Options.PoolLimit ?? 10,
      IdleTimeout: pool.IdleTimeout ?? 30000,
      AcquireTimeout: pool.AcquireTimeout ?? 10000,
    };
  }

  private _state: ConnectionState = ConnectionState.Disconnected;

  /**
   * Current connection lifecycle state.
   */
  public get State(): ConnectionState {
    return this._state;
  }

  /**
   * Records a state transition and logs it. Repeat transitions to the same state are ignored.
   */
  protected setState(state: ConnectionState): void {
    if (this._state === state) {
      return;
    }

    const previous = this._state;
    this._state = state;

    const fields = { connection: this.Options.Name, state, previousState: previous };
    if (state === ConnectionState.Connected) {
      this.Log.info(fields, STATE_CHANGE_TEMPLATE);
    } else if (state === ConnectionState.Degraded || state === ConnectionState.Disconnected) {
      this.Log.warn(fields, STATE_CHANGE_TEMPLATE);
    } else {
      this.Log.trace(fields, STATE_CHANGE_TEMPLATE);
    }
  }

  /**
   * Effective resilience settings with defaults applied.
   */
  protected resolvedResilienceOptions(): Required<IConnectionResilienceOptions> {
    const r = this.Options.Resilience ?? {};

    return {
      HealthCheckInterval: r.HealthCheckInterval ?? 30000,
      MaxRetries: r.MaxRetries ?? 5,
      RetryDelay: r.RetryDelay ?? 200,
      MaxRetryDelay: r.MaxRetryDelay ?? 5000,
    };
  }

  /**
   * True when the error means the transport died rather than the statement being wrong.
   * Drivers override to add dialect-specific codes.
   */
  protected isRetryableError(err: unknown): boolean {
    return isRetryableErrorCode(err);
  }

  /**
   * Runs `operation`, and on a retryable transport failure reconnects and retries with bounded
   * exponential backoff. Query errors propagate on the first attempt untouched.
   */
  protected async withReconnect<R>(operation: () => Promise<R>): Promise<R> {
    const { MaxRetries, RetryDelay, MaxRetryDelay } = this.resolvedResilienceOptions();
    let lastError: unknown;

    for (let attempt = 0; attempt <= MaxRetries; attempt++) {
      try {
        const result = await operation();
        this.setState(ConnectionState.Connected);
        return result;
      } catch (err) {
        if (!this.isRetryableError(err)) {
          throw err;
        }

        // a removed connection stays closed: nothing would ever close a pool opened here
        if (this._retired) {
          throw this._removed();
        }

        lastError = err;
        this.setState(ConnectionState.Degraded);

        if (attempt === MaxRetries) {
          break;
        }

        const wait = backoffDelay(attempt, RetryDelay, MaxRetryDelay);
        this.Log.warn({ error: err, connection: this.Options.Name, attempt: attempt + 1, maxRetries: MaxRetries, wait }, 'connection ${connection} lost; reconnect attempt ${attempt}/${maxRetries} in ${wait}ms');
        await delay(wait);

        try {
          this.setState(ConnectionState.Connecting);
          await this.connect();
        } catch (reconnectErr) {
          this.Log.warn({ error: reconnectErr, attempt: attempt + 1, connection: this.Options.Name }, 'reconnect attempt ${attempt} for ${connection} failed');
          this.setState(ConnectionState.Degraded);
        }
      }
    }

    this.setState(ConnectionState.Disconnected);
    throw lastError;
  }

  private _healthCheckTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Starts the periodic health probe. Replaces the single startup `ping()` — a connection that
   * was healthy at boot tells you nothing about a pool holding sockets to a database that has
   * since restarted. No-op when `Resilience.HealthCheckInterval` is 0. Idempotent.
   */
  public startHealthCheck(): void {
    const { HealthCheckInterval } = this.resolvedResilienceOptions();

    if (HealthCheckInterval <= 0 || this._healthCheckTimer !== null) {
      return;
    }

    this._healthCheckTimer = setInterval(() => {
      void this.runHealthCheck();
    }, HealthCheckInterval);

    // Never hold the process open just to probe a database.
    if (typeof (this._healthCheckTimer as any).unref === 'function') {
      (this._healthCheckTimer as any).unref();
    }
  }

  /**
   * Stops the periodic health probe. Idempotent.
   */
  public stopHealthCheck(): void {
    if (this._healthCheckTimer !== null) {
      clearInterval(this._healthCheckTimer);
      this._healthCheckTimer = null;
    }
  }

  /**
   * One health probe. A failed probe degrades the driver and attempts a single reconnect; it
   * never throws, because it runs on a timer with no caller to receive the error.
   */
  protected async runHealthCheck(): Promise<void> {
    this.publishPoolMetrics();

    let alive = false;

    try {
      alive = await this.ping();
    } catch {
      alive = false;
    }

    if (alive) {
      this.setState(ConnectionState.Connected);
      return;
    }

    this.setState(ConnectionState.Degraded);

    try {
      // The driver stays DEGRADED even when reconnecting succeeds: a fresh handle is not
      // evidence that queries work. Only the next successful probe promotes it back to
      // Connected — drivers whose own connect() verifies the link ( mysql takes and releases
      // a real connection ) set the state themselves.
      await this.connect();
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.Name }, 'health check reconnect for ${connection} failed');
    }
  }

  /**
   * Point-in-time pool state. The base implementation reports an empty pool; drivers that own a
   * real pool override it. Must never throw — it runs on the health-check timer.
   */
  public poolMetrics(): IPoolMetrics {
    return { Size: 0, InUse: 0, Waiting: 0 };
  }

  /**
   * Pushes the current pool state and connection state to the shared `Metrics` registry from
   * `@spinajs/telemetry-common`. Nothing has to be wired for this to work — `Metrics` owns a
   * private registry and `@spinajs/telemetry`'s `/metrics` endpoint renders that same singleton.
   */
  public publishPoolMetrics(): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      const labels = { connection: this.Options.Name };
      const pool = this.poolMetrics();

      ormGauge(metrics, ORM_METRIC_KEY_POOL_SIZE).set(labels, pool.Size);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_IN_USE).set(labels, pool.InUse);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_WAITING).set(labels, pool.Waiting);
      ormGauge(metrics, ORM_METRIC_KEY_CONNECTION_STATE).set(labels, this.State === ConnectionState.Connected ? 1 : 0);
    } catch (err) {
      // Telemetry must never break a connection. This runs first on every health tick, so a
      // registry that throws — or a driver built outside DI, as tooling and tests do — would
      // otherwise stop the probe that follows it from ever running.
      this.Log?.trace({ error: err, connection: this.Options.Name }, 'publishing pool metrics for ${connection} failed');
    }
  }

  /**
   * Records one pool-acquire wait, in SECONDS ( prometheus convention ). Drivers that own a real
   * pool call this from the acquire callback; keeping the prom-client objects behind this method
   * is what stops every driver from needing to know about `@spinajs/telemetry-common`. Never
   * throws, for the same reason `publishPoolMetrics` never throws.
   */
  public observeAcquireSeconds(seconds: number): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      ormHistogram(metrics, ORM_METRIC_KEY_ACQUIRE_SECONDS).observe({ connection: this.Options.Name }, seconds);
    } catch (err) {
      this.Log?.trace({ error: err, connection: this.Options.Name }, 'observing pool acquire time for ${connection} failed');
    }
  }

  /**
   * Creates select query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public select<T>(): SelectQueryBuilder<T> {
    return this.Container.resolve(SelectQueryBuilder, [this]) as SelectQueryBuilder<T>;
  }

  /**
   * Creates delete query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public del<T>(): DeleteQueryBuilder<T> {
    return this.Container.resolve(DeleteQueryBuilder, [this]) as DeleteQueryBuilder<T>;
  }

  /**
   * Creates insert query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public insert(): InsertQueryBuilder {
    return this.Container.resolve(InsertQueryBuilder, [this]);
  }

  /**
   * Truncates given table
   */
  public truncate(table: string): TruncateTableQueryBuilder {
    const b = this.Container.resolve(TruncateTableQueryBuilder, [this]);
    b.setTable(table);
    return b;
  }

  /**
   * Creates update query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public update<T>(): UpdateQueryBuilder<T> {
    return this.Container.resolve(UpdateQueryBuilder, [this]);
  }

  /**
   * Creates schema query builder associated with this connection.
   * This can be use to modify database structure
   */
  public schema(): SchemaQueryBuilder {
    return this.Container.resolve(SchemaQueryBuilder, [this]);
  }

  /**
   * The database's current instant less `amount` units: `where('CreatedAt', '<', driver.ago(7, 'day'))`. Like `now()`,
   * computed by the database like `now()` (on PostgreSQL that is the start of the transaction), so an event body
   * re-evaluates it on every run. Validated by `SqlExpressions.ago()`.
   */
  public ago(amount: number, unit: IntervalUnit): RawQuery {
    return RawQuery.create(this.Container.resolve(SqlExpressions).ago(amount, unit));
  }

  /** The database's current instant: `where('expires_at', '>', driver.now())`, or `driver.now().Query` inside raw SQL. */
  public now(): RawQuery {
    return RawQuery.create(this.Container.resolve<NowExpression>(NowExpression).sql());
  }

  /**
   * The database's current instant in epoch milliseconds, read when the statement runs rather than when its transaction
   * began. Drivers implement it; the default throws `NotSupported`.
   */
  public async epochMillis(): Promise<number> {
    throw new NotSupported(`driver ${this.Options.Driver} cannot read the database time`);
  }

  /**
   * Creates index query builder associated with this connection.
   * This can be use to create table indexes
   */
  public index(): IndexQueryBuilder {
    return this.Container.resolve(IndexQueryBuilder, [this]);
  }

  /**
   * Opens a transaction and returns its per-transaction context. Drivers that pool connections
   * acquire one here and put it on the context; drivers with a single shared handle return a
   * context without a connection.
   */
  protected abstract _begin(options?: ITransactionOptions): Promise<ITransactionContext>;

  /**
   * Commits the transaction described by `ctx`.
   */
  protected abstract _commit(ctx: ITransactionContext): Promise<void>;

  /**
   * Rolls the transaction described by `ctx` back.
   */
  protected abstract _rollback(ctx: ITransactionContext): Promise<void>;

  /**
   * Takes a named savepoint inside the transaction described by `ctx`.
   */
  protected abstract _savepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Releases a named savepoint — the nested block succeeded and its changes fold into the
   * enclosing transaction.
   */
  protected abstract _releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Discards everything done since a named savepoint, leaving the enclosing transaction intact.
   */
  protected abstract _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Releases whatever `_begin` acquired. Called exactly once per transaction, on every exit
   * path. A no-op for drivers that acquire nothing.
   */
  protected abstract _dispose(ctx: ITransactionContext): Promise<void>;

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
   * @param options - optional isolation level, validated against {@link SupportedIsolationLevels}
   */
  public async transaction<R>(cb: TransactionCallback<R>, options?: ITransactionOptions): Promise<R> {
    if (options?.isolation && !this.SupportedIsolationLevels.includes(options.isolation)) {
      throw new OrmException(`isolation level ${options.isolation} not supported by driver ${this.Options.Driver}`);
    }

    const active = this.TransactionInScope;

    // already inside a transaction — nest with a savepoint rather than opening a second one
    if (active) {
      return this._nested(active, cb);
    }

    return this._outermost(cb, options);
  }

  private async _nested<R>(active: ITransactionContext, cb: TransactionCallback<R>): Promise<R> {
    const level = this._levelOf(active);
    const close = await this._openOn(level);
    if ((active.ended === true || active.ending === true) && this.ReroutesEndedTransaction) {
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
    const ms = DI.get(Configuration)?.get<number>('db.Transaction.TurnWarnMs', TURN_WARN_MS) ?? TURN_WARN_MS;
    if (ms <= 0) return;
    level.watch = setTimeout(() => {
      let depth = 0;
      for (let up = level.parent; up !== undefined; up = up.parent) depth++;
      this.Log?.warn({ connection: this.Options.Name, depth, heldMs: ms, waiting: level.waiting.length }, TURN_WARN_TEMPLATE);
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
    await this._savepoint(active, name);

    // a savepoint ends with its outermost transaction: once the COMMIT or ROLLBACK was sent, its end statement could only fail or reach the wrong session
    try {
      const result = await cb(this);
      await this._endSavepoint(inner, () => (active.ended === true || active.ending === true ? Promise.resolve() : this._releaseSavepoint(active, name)));
      if (outer !== active.level) for (const queued of inner.queued) outer.queued.push(queued);
      return result;
    } catch (err) {
      await this._endSavepoint(inner, () => {
        this._dropQueued(active, inner.queued);
        return active.ended === true || active.ending === true ? Promise.resolve() : this._rollbackToSavepoint(active, name);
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
    if (ctx.ended !== true && (ctx.ending !== true || !this.ReroutesEndedTransaction)) return this._track(level, run);
    if (!this.ReroutesEndedTransaction) return run();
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
    return this._whenOpen(() => this._outermostOpen(cb, options, settings));
  }

  private async _outermostOpen<R>(cb: TransactionCallback<R>, options?: ITransactionOptions, settings?: SessionSettings): Promise<R> {
    const run = () => this._runOutermost(cb, options, settings);
    // The queue slot is released before the afterCommit callbacks run, so a callback can open a
    // transaction of its own instead of waiting for the slot its own transaction still holds.
    const { result, afterCommit } = this.supportedFeatures().concurrentTransactions === false ? await this._enqueueOutermost(run) : await run();

    await this._runAfterCommit(afterCommit);
    return result;
  }

  /** The merged {@link ConnectionSessionSettings} of the current async path, later providers winning; `undefined` when none apply. */
  protected sessionSettings(): Promise<SessionSettings | undefined> {
    return this._mergeSessionSettings(this._sessionSettingsProviders());
  }

  /** The session settings a statement issued now would run with; a result cache keys on them. */
  public sessionSettingsInScope(): Promise<SessionSettings | undefined> {
    return this.sessionSettings();
  }

  private _sessionSettingsProviders(): ConnectionSessionSettings[] {
    // Drivers built outside DI (test doubles) have no container until resolve() runs.
    return this.Container?.resolve(Array.ofType(ConnectionSessionSettings)) ?? [];
  }

  private async _mergeSessionSettings(providers: readonly ConnectionSessionSettings[]): Promise<SessionSettings | undefined> {
    const merged: Record<string, string> = {};
    for (const p of providers) Object.assign(merged, (await p.settings(this)) ?? {});
    return Object.keys(merged).length === 0 ? undefined : merged;
  }

  /**
   * Drivers route every statement through this. Inside a transaction a statement waits while a savepoint is open on its
   * level. Outside one, statements that carry session settings run in a transaction of their own: the settings are
   * transaction-local, so they never stay on a pooled connection. Without providers and without an open savepoint `run`
   * starts synchronously, so a driver's own statement ordering is unchanged. A connection added at run time opens here first.
   */
  protected withSessionSettings<R>(run: () => Promise<R>): Promise<R> {
    return this._whenOpen(() => this._withSettings(run));
  }

  private _withSettings<R>(run: () => Promise<R>): Promise<R> {
    const active = this.TransactionInScope;
    if (active !== undefined) return this._inTurn(active, run);
    const providers = this._sessionSettingsProviders();
    if (providers.length === 0) return run();
    return this._mergeSessionSettings(providers).then((settings) => (settings === undefined ? run() : this._outermost(run, undefined, settings)));
  }

  private _outermostQueue: Promise<unknown> = Promise.resolve();

  private _enqueueOutermost<T>(run: () => Promise<T>): Promise<T> {
    const turn = this._outermostQueue.then(run);
    this._outermostQueue = turn.catch(() => undefined);
    return turn;
  }

  private async _runOutermost<R>(cb: TransactionCallback<R>, options?: ITransactionOptions, known?: SessionSettings): Promise<{ result: R; afterCommit: (() => void | Promise<void>)[] }> {
    // Computed before BEGIN: a provider may run queries of its own, which must not wait for this transaction's connection.
    const settings = known ?? (await this.sessionSettings());
    const apply = settings === undefined ? undefined : this.Container.resolve(SessionSettingsQueryBuilder, [this, settings]);
    // A dialect without session settings throws here, before a transaction is opened for nothing.
    apply?.toDB();

    const ctx = await this._begin(options);
    ctx.depth = 0;
    let markEnded: () => void = () => undefined;
    ctx.end = new Promise<void>((resolve) => (markEnded = resolve));

    let result: R;
    try {
      result = await this.TransactionStorage.run(ctx, async () => {
        if (apply !== undefined) await this.execute(apply);
        return cb(this);
      });
      await this._drainTransaction(ctx, () => {
        ctx.ending = true;
        return this._commit(ctx);
      });
    } catch (err) {
      // swallow a rollback failure so it cannot mask whatever actually went wrong
      await this._drainTransaction(ctx, () => {
        ctx.ending = true;
        return this._rollback(ctx).catch(() => undefined);
      });
      throw err;
    } finally {
      // set only after _dispose: orm-mysql's _dispose reads `ended` as "COMMIT or ROLLBACK answered" and restores
      // autocommit only then; `ending` already re-routes late work while _dispose runs
      try {
        await this._dispose(ctx);
      } finally {
        ctx.ended = true;
        markEnded();
      }
    }

    return { result, afterCommit: ctx.afterCommit ?? [] };
  }

  /**
   * Inside a transaction, keeps other writers off `table` until it ends; readers go on.
   * Drivers implement it; the default throws `NotSupported`.
   */
  public async lockTableShared(table: string): Promise<void> {
    throw new NotSupported(`driver ${this.Options.Driver} cannot lock table ${table}`);
  }

  protected assertInTransaction(operation: string): void {
    if (!this.CurrentTransaction) {
      throw new InvalidOperation(`${operation} must run inside a transaction`);
    }
  }

  /**
   * Runs `cb` after the outermost transaction in scope commits, or at once when none is open.
   * Queued callbacks run in registration order once the connection is released, before
   * `transaction()` resolves. A rollback drops what was queued inside the part it rolls back:
   * everything for the outermost transaction, what was queued inside the savepoint for a
   * savepoint. A callback that throws is logged and never rethrown.
   */
  public async afterCommit(cb: () => void | Promise<void>): Promise<void> {
    const active = this.TransactionInScope;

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
        this.Log?.error({ error: err, connection: this.Options.Name }, 'afterCommit callback on connection ${connection} failed');
      }
    }
  }
}
