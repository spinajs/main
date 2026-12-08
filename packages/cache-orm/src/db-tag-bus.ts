import { randomBytes } from 'node:crypto';
import { TagBus, preferTagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Injectable, Singleton } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import { cacheOrmSettings } from './config.js';
import { tagLogDriver } from './connections.js';
import { CacheTagLogWriteFailed } from './errors.js';
import { cacheFailed, cacheWarn } from './log.js';
import { TransactionalTagBus } from './publish.js';
import { recentBumps } from './recent.js';
import { appendTags, hasTagLog } from './tag-log.js';

const missingLog = (connection: string): string =>
  `cache-orm: cache_tag_log is missing on connection ${connection}; other processes will not see its invalidations. Declare @Migration(<connection>) on a subclass of CacheTagLog_2026_11_17_00_00_00 (docs/cache-orm/03-tag-log.md)`;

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
    if (driver.CurrentTransaction === undefined) {
      await this.append(driver, bumps);
      this.deliver(bumps);
      return;
    }
    await this.appendInTransaction(driver, bumps);
    await driver.afterCommit(() => this.deliver(bumps));
  }

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    // A wrapper keeps two subscriptions of one function apart.
    const entry = (bumps: readonly TagBump[]): void => fn(bumps);
    this.subscribers.add(entry);
    return () => {
      this.subscribers.delete(entry);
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

  /** Whether the connection has its log table; a missing one is checked again at most once per poll interval. */
  protected async ready(driver: OrmDriver): Promise<boolean> {
    const now = this.now();
    const known = this.readiness.get(driver);
    if (known !== undefined && (known.ready || now - known.at < cacheOrmSettings().tagLog.pollMs)) return known.ready;
    const ready = await hasTagLog(driver);
    if (!ready && known === undefined) cacheWarn({ connection: driver.Options.Name }, missingLog(String(driver.Options.Name)));
    this.readiness.set(driver, { ready, at: now });
    return ready;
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
