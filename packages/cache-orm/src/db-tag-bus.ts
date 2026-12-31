import { randomBytes } from 'node:crypto';
import { CACHE_METRICS, TagBus, preferTagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { ListenerSet } from '@spinajs/util';
import { MESSAGE_STAMP } from './db-message-transport.js';
import { TransactionalTagBus } from './transactional-tag-bus.js';
import { CacheTagLog } from './tag-log.js';
import type { TagLogRow } from './tag-log.js';
import { TagLogTail } from './tag-log-tail.js';

/** The default bus while this package is loaded: bumps travel through cache_tag_log in the writer's transaction. */
@Singleton()
@Injectable(TagBus)
export class DbTagBus extends TransactionalTagBus {
  /** Written into every row this instance appends; its own tail skips them. */
  public readonly origin = randomBytes(8).toString('hex');

  @Autoinject(CacheTagLog)
  protected TagLog: CacheTagLog;

  @Autoinject(TagLogTail)
  protected Tail: TagLogTail;

  @Logger('cache')
  protected Log: Log;

  protected readonly subscribers = new ListenerSet<readonly TagBump[]>((error) => this.Log.warn({ error }, 'cache-orm: a tag bus subscriber failed'));

  public get Polling(): boolean {
    return this.Tail.Running;
  }

  /** Reads every log once and delivers what other processes appended; one poll at a time. */
  public poll(): Promise<number> {
    return this.Tail.poll();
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
      await this.appendCommitted(driver, bumps);
      this.deliver(bumps);
      return;
    }
    await this.TagLog.append(driver, bumps, this.origin);
    await driver.Transactions.afterCommit(() => this.deliver(bumps));
  }

  /** The first subscriber starts the tail, the last one to leave stops it. */
  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    const remove = this.subscribers.add(fn);
    if (!this.Tail.Running) this.Tail.start((rows) => this.deliverForeign(rows));
    return () => {
      remove();
      if (this.subscribers.size === 0) this.Tail.stop();
    };
  }

  /** Hands bumps to the subscribers in this process. */
  protected deliver(bumps: readonly TagBump[]): void {
    if (bumps.length === 0) return;
    this.subscribers.emit(bumps);
  }

  /** Rows of this instance are not delivered again: they were, at their commit. Rows of DbMessageTransport are not bumps. */
  private deliverForeign(rows: readonly TagLogRow[]): number {
    const foreign = rows.filter((row) => row.origin !== this.origin && row.stamp !== MESSAGE_STAMP).map((row) => ({ tag: row.tag, version: row.stamp }));
    this.deliver(foreign);
    return foreign.length;
  }

  /** The write has committed already: a failed append is counted, and only other processes miss the bump. */
  private async appendCommitted(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    try {
      await this.TagLog.append(driver, bumps, this.origin);
    } catch (error) {
      Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' });
      this.Log.warn({ op: 'publish', error }, 'cache-orm: publish failed; entries that read the written rows may stay until their TTL');
    }
  }
}

// Above InProcessTagBus (rank 0): the default whenever this package is loaded, unless cache.bus names another.
preferTagBus('DbTagBus', 10);
