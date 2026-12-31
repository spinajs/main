import { AsyncResource } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { CACHE_METRICS, TagBus, preferTagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { ListenerSet } from '@spinajs/util';
import { LogCursor } from './cursor.js';
import { CacheTagLogWriteFailed } from './errors.js';
import { TransactionalTagBus } from './transactional-tag-bus.js';
import { recentBumps } from './recent.js';
import { CacheTagLog } from './tag-log.js';
import type { TagLogConnection, TagLogRow } from './tag-log.js';

export const TAG_LOG_GAP_EXPIRED = 'cache.orm.tagLog.gapExpired';

// Made at module load, outside every request and transaction: no poll may run in the async context of whoever subscribed first.
const DETACHED = new AsyncResource('cache-orm:tag-log-tail');
// A full batch is read again at once, up to this many times per poll.
const MAX_ROUNDS = 10;

/** The default bus while this package is loaded: bumps travel through cache_tag_log in the writer's transaction. */
@Singleton()
@Injectable(TagBus)
export class DbTagBus extends TransactionalTagBus {
  /** Written into every row this instance appends; its own tail skips them. */
  public readonly origin = randomBytes(8).toString('hex');

  @Autoinject(CacheTagLog)
  protected TagLog: CacheTagLog;

  @Config('cache.orm.tagLog.pollMs')
  protected PollMs: number;

  @Config('cache.orm.tagLog.lagWindowMs')
  protected LagWindowMs: number;

  @Config('cache.orm.tagLog.batch')
  protected Batch: number;

  @Logger('cache')
  protected Log: Log;

  protected readonly subscribers = new ListenerSet<readonly TagBump[]>((error) => this.warn({ error }, 'cache-orm: a tag bus subscriber failed'));

  private readonly cursors = new Map<OrmDriver, LogCursor>();

  private timer: ReturnType<typeof setInterval> | undefined;

  private polling: Promise<number> | undefined;

  public get Polling(): boolean {
    return this.timer !== undefined;
  }

  /** Reads every log once and delivers what other processes appended; one poll at a time. */
  public poll(): Promise<number> {
    this.polling ??= this.pollAll().finally(() => {
      this.polling = undefined;
    });
    return this.polling;
  }

  /** An invalidation outside a write, logged on cache.orm.tagLog.connection; rejects when no connection has that name. */
  public async publish(bumps: readonly TagBump[]): Promise<void> {
    let driver: OrmDriver | undefined;
    try {
      driver = this.TagLog.connection();
    } catch (error) {
      this.deliver(bumps);
      throw error;
    }
    if (driver === undefined) {
      this.deliver(bumps);
      return;
    }
    await this.publishIn(driver, bumps);
  }

  public async publishIn(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    if (driver.Transactions.Current === undefined) {
      await this.append(driver, bumps);
      this.deliver(bumps);
      return;
    }
    await this.appendInTransaction(driver, bumps);
    await driver.Transactions.afterCommit(() => this.deliver(bumps));
  }

  /** The first subscriber starts the tail, the last one to leave stops it. */
  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    const remove = this.subscribers.add(fn);
    this.start();
    return () => {
      remove();
      if (this.subscribers.size === 0) this.stop();
    };
  }

  protected now(): number {
    return Date.now();
  }

  /** Hands bumps to this process: its caches and the replica guard. */
  protected deliver(bumps: readonly TagBump[]): void {
    if (bumps.length === 0) return;
    recentBumps.record(bumps);
    this.subscribers.emit(bumps);
  }

  private start(): void {
    if (this.timer !== undefined) return;
    const pollMs = this.PollMs;
    this.timer = DETACHED.runInAsyncScope(() =>
      setInterval(() => {
        void this.poll();
      }, pollMs),
    );
    this.timer.unref();
  }

  private stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async pollAll(): Promise<number> {
    let delivered = 0;
    let connections: TagLogConnection[];
    try {
      connections = this.TagLog.connections();
    } catch (error) {
      this.pollFailed(error);
      return 0;
    }
    for (const { driver, declared } of connections) {
      try {
        delivered += await this.pollDriver(driver, !declared);
      } catch (error) {
        this.pollFailed(error);
      }
    }
    return delivered;
  }

  private async pollDriver(driver: OrmDriver, quiet: boolean): Promise<number> {
    if (!(await this.TagLog.ready(driver, quiet))) return 0;
    const lagWindowMs = this.LagWindowMs;
    const batch = this.Batch;
    const now = this.now();
    const cursor = this.cursors.get(driver) ?? (await this.openCursor(driver, now - lagWindowMs));
    let delivered = this.take(cursor, await this.TagLog.readSeqs(driver, cursor.gaps()), now);
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const fresh = await this.TagLog.readAfter(driver, cursor.applied, batch);
      delivered += this.take(cursor, fresh, now);
      if (fresh.length < batch) break;
    }
    const given = cursor.expire(now, lagWindowMs);
    if (given > 0) Perf.count(TAG_LOG_GAP_EXPIRED, given, { connection: String(driver.Options.Name) });
    return delivered;
  }

  /** A new tail starts after the rows that can no longer be uncommitted. */
  private async openCursor(driver: OrmDriver, before: number): Promise<LogCursor> {
    const cursor = new LogCursor(await this.TagLog.lastSeqBefore(driver, before));
    this.cursors.set(driver, cursor);
    return cursor;
  }

  /** Rows of this instance move the cursor and are not delivered again: they were, at their commit. */
  private take(cursor: LogCursor, rows: readonly TagLogRow[], now: number): number {
    const foreign = cursor
      .accept(rows, now)
      .filter((row) => row.origin !== this.origin)
      .map((row) => ({ tag: row.tag, version: row.stamp }));
    this.deliver(foreign);
    return foreign.length;
  }

  /** The write has committed already: a failed append is counted, and only other processes miss the bump. */
  private async append(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    try {
      if (await this.TagLog.ready(driver)) await this.TagLog.append(driver, bumps, this.origin);
    } catch (error) {
      Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' });
      this.warn({ op: 'publish', error }, 'cache-orm: publish failed; entries that read the written rows may stay until their TTL');
    }
  }

  /** The invalidation commits with its write or the write fails (owner decision); only a table missing from the start degrades. */
  private async appendInTransaction(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    try {
      if (await this.TagLog.ready(driver)) await this.TagLog.append(driver, bumps, this.origin);
    } catch (error) {
      throw new CacheTagLogWriteFailed(
        `cache-orm: appending ${bumps.length} invalidations to cache_tag_log on connection ${String(driver.Options.Name)} failed inside the transaction that wrote them, so that transaction fails too (DbTagBus)`,
        error,
      );
    }
  }

  private pollFailed(error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'poll' });
    this.warn({ op: 'poll', error }, 'cache-orm: poll failed; the next poll reads the log again');
  }

  /** Called where the failure was already dealt with: a logger that cannot write must not make it an error. */
  private warn(fields: Record<string, unknown>, message: string): void {
    try {
      this.Log.warn(fields, message);
    } catch {
      return;
    }
  }
}

// Above InProcessTagBus (rank 0): the default whenever this package is loaded, unless cache.bus names another.
preferTagBus('DbTagBus', 10);
