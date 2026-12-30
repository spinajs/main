import { AsyncResource } from 'node:async_hooks';
import { CACHE_METRICS } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, NewInstance } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { LogCursor } from './cursor.js';
import { CacheTagLog } from './tag-log.js';
import type { TagLogConnection, TagLogRow } from './tag-log.js';

export const TAG_LOG_GAP_EXPIRED = 'cache.orm.tagLog.gapExpired';

// Made at module load, outside every request and transaction: no poll may run in the async context of whoever started the tail.
const DETACHED = new AsyncResource('cache-orm:tag-log-tail');
// A full batch is read again at once, up to this many times per poll.
const MAX_ROUNDS = 10;

/** Takes rows in the order they were read, those of this process included, and returns how many it delivered. */
export type TagLogReceiver = (rows: readonly TagLogRow[]) => number;

/** Reads the log of every connection once per `cache.orm.tagLog.pollMs`. Every reader has its own, with its own cursors. */
@NewInstance()
export class TagLogTail {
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

  private readonly cursors = new Map<OrmDriver, LogCursor>();

  private receive: TagLogReceiver | undefined;

  private startedAt = Date.now();

  private timer: ReturnType<typeof setInterval> | undefined;

  private polling: Promise<number> | undefined;

  public get Running(): boolean {
    return this.timer !== undefined;
  }

  /** One receiver at a time. Started again after stop(), the tail goes on where it stopped. */
  public start(receive: TagLogReceiver): void {
    this.stop();
    this.receive = receive;
    this.startedAt = Date.now();
    this.timer = DETACHED.runInAsyncScope(() => setInterval(() => void this.poll(), this.PollMs));
    this.timer.unref();
  }

  public stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.receive = undefined;
  }

  /** Reads every log once, one poll at a time; returns how many rows the receiver delivered. */
  public poll(): Promise<number> {
    this.polling ??= this.pollAll().finally(() => {
      this.polling = undefined;
    });
    return this.polling;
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
    const now = Date.now();
    const cursor = this.cursors.get(driver) ?? (await this.openCursor(driver));
    let delivered = this.take(cursor, await this.TagLog.readSeqs(driver, cursor.gaps()), now);
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const fresh = await this.TagLog.readAfter(driver, cursor.applied, this.Batch);
      delivered += this.take(cursor, fresh, now);
      if (fresh.length < this.Batch) break;
    }
    const given = cursor.expire(now, this.LagWindowMs);
    if (given > 0) Perf.count(TAG_LOG_GAP_EXPIRED, given, { connection: String(driver.Options.Name) });
    return delivered;
  }

  /**
   * After the rows that were certainly committed when the tail started. Counted from the start and not from this poll:
   * the first poll of a connection may come late, and what was appended since the start has to be delivered.
   */
  private async openCursor(driver: OrmDriver): Promise<LogCursor> {
    const cursor = new LogCursor(await this.TagLog.lastSeqBefore(driver, this.startedAt - this.LagWindowMs));
    this.cursors.set(driver, cursor);
    return cursor;
  }

  private take(cursor: LogCursor, rows: readonly TagLogRow[], now: number): number {
    const taken = cursor.accept(rows, now);
    return taken.length === 0 ? 0 : (this.receive?.(taken) ?? 0);
  }

  private pollFailed(error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'poll' });
    this.Log.warn({ op: 'poll', error }, 'cache-orm: poll failed; the next poll reads the log again');
  }
}
