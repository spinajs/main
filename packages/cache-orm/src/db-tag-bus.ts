import { AsyncResource } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { TagBus, preferTagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Injectable, Singleton } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { cacheOrmSettings } from './config.js';
import { declaredLogDrivers, logDrivers, tagLogDriver } from './connections.js';
import { LogCursor } from './cursor.js';
import { CacheTagLogWriteFailed } from './errors.js';
import { cacheFailed, cacheWarn } from './log.js';
import { TransactionalTagBus } from './transactional-tag-bus.js';
import { recentBumps } from './recent.js';
import { appendTags, hasTagLog, lastSeqBefore, readAfter, readSeqs } from './tag-log.js';
import type { TagLogRow } from './tag-log.js';

const missingLog = (connection: string): string =>
  `cache-orm: cache_tag_log is missing on connection ${connection}; other processes will not see its invalidations. Declare @Migration(<connection>) on a subclass of CacheTagLog_2026_11_17_00_00_00 (docs/cache-orm/03-tag-log.md)`;

export const TAG_LOG_GAP_EXPIRED = 'cache.orm.tagLog.gapExpired';

// Made at module load, outside every request and transaction: no poll may run in the async context of whoever subscribed first.
const DETACHED = new AsyncResource('cache-orm:tag-log-tail');
// A full batch is read again at once, up to this many times per poll.
const MAX_ROUNDS = 10;

interface Readiness {
  readonly ready: boolean;
  readonly at: number;
}

/** The default bus while this package is loaded: bumps travel through cache_tag_log in the writer's transaction. */
@Singleton()
@Injectable(TagBus)
export class DbTagBus extends TransactionalTagBus {
  /** Written into every row this instance appends; its own tail skips them. */
  public readonly origin = randomBytes(8).toString('hex');

  protected readonly subscribers = new Set<(bumps: readonly TagBump[]) => void>();

  private readonly readiness = new Map<OrmDriver, Readiness>();

  private readonly warned = new Set<OrmDriver>();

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

  /** An invalidation outside a write, logged on cache.orm.tagLog.connection. */
  public async publish(bumps: readonly TagBump[]): Promise<void> {
    const driver = tagLogDriver();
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
    // A wrapper keeps two subscriptions of one function apart.
    const entry = (bumps: readonly TagBump[]): void => fn(bumps);
    this.subscribers.add(entry);
    this.start();
    return () => {
      this.subscribers.delete(entry);
      if (this.subscribers.size === 0) this.stop();
    };
  }

  /** A missing log is remembered for a poll interval; the migration that creates it ends that at once. */
  public logCreated(): void {
    this.readiness.clear();
  }

  protected now(): number {
    return Date.now();
  }

  /** Hands bumps to this process: its caches and the replica guard. */
  protected deliver(bumps: readonly TagBump[]): void {
    if (bumps.length === 0) return;
    recentBumps.record(bumps);
    for (const fn of [...this.subscribers]) {
      try {
        fn(bumps);
      } catch (error) {
        cacheWarn({ error }, 'cache-orm: a tag bus subscriber failed');
      }
    }
  }

  /**
   * Whether the connection has its log table; a missing one is checked again at most once per poll interval. `quiet`
   * is for a connection no cacheable model declares: the tail reads it in case a router writes there.
   */
  protected async ready(driver: OrmDriver, quiet = false): Promise<boolean> {
    const now = this.now();
    const known = this.readiness.get(driver);
    let ready: boolean;
    if (known !== undefined && (known.ready || now - known.at < cacheOrmSettings().tagLog.pollMs)) {
      ready = known.ready;
    } else {
      ready = await hasTagLog(driver);
      this.readiness.set(driver, { ready, at: now });
    }
    // Outside the cache check: the quiet tail refreshes the entry of a routed connection before any append reads it.
    if (!ready && !quiet && !this.warned.has(driver)) {
      this.warned.add(driver);
      cacheWarn({ connection: driver.Options.Name }, missingLog(String(driver.Options.Name)));
    }
    return ready;
  }

  private start(): void {
    if (this.timer !== undefined) return;
    const pollMs = cacheOrmSettings().tagLog.pollMs;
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
    let declared: Set<OrmDriver>;
    try {
      declared = declaredLogDrivers();
    } catch (error) {
      cacheFailed(undefined, 'poll', error);
      return 0;
    }
    for (const driver of logDrivers()) {
      try {
        delivered += await this.pollDriver(driver, !declared.has(driver));
      } catch (error) {
        cacheFailed(undefined, 'poll', error);
      }
    }
    return delivered;
  }

  private async pollDriver(driver: OrmDriver, quiet: boolean): Promise<number> {
    if (!(await this.ready(driver, quiet))) return 0;
    const { lagWindowMs, batch } = cacheOrmSettings().tagLog;
    const now = this.now();
    const cursor = this.cursors.get(driver) ?? (await this.openCursor(driver, now - lagWindowMs));
    let delivered = this.take(cursor, await readSeqs(driver, cursor.gaps()), now);
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const fresh = await readAfter(driver, cursor.applied, batch);
      delivered += this.take(cursor, fresh, now);
      if (fresh.length < batch) break;
    }
    const given = cursor.expire(now, lagWindowMs);
    if (given > 0) Perf.count(TAG_LOG_GAP_EXPIRED, given, { connection: String(driver.Options.Name) });
    return delivered;
  }

  /** A new tail starts after the rows that can no longer be uncommitted. */
  private async openCursor(driver: OrmDriver, before: number): Promise<LogCursor> {
    const cursor = new LogCursor(await lastSeqBefore(driver, before));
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
    if (!(await this.ready(driver))) return;
    try {
      await appendTags(driver, bumps, this.origin, Date.now());
    } catch (error) {
      cacheFailed(undefined, 'publish', error);
    }
  }

  /** The invalidation commits with its write or the write fails (owner decision); only a table missing from the start degrades. */
  private async appendInTransaction(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    if (!(await this.ready(driver))) return;
    try {
      await appendTags(driver, bumps, this.origin, Date.now());
    } catch (error) {
      throw new CacheTagLogWriteFailed(
        `cache-orm: appending ${bumps.length} invalidations to cache_tag_log on connection ${String(driver.Options.Name)} failed inside the transaction that wrote them, so that transaction fails too (DbTagBus)`,
        error,
      );
    }
  }
}

// Above InProcessTagBus (rank 0): the default whenever this package is loaded, unless cache.bus names another.
preferTagBus('DbTagBus', 10);
