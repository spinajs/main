import { CacheConfigError } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { Orm, rowsAffected } from '@spinajs/orm';
import type { OrmDriver, SelectQueryBuilder } from '@spinajs/orm';
import { chunk, isDefined } from '@spinajs/util';
import { CacheableModels } from './cacheable-models.js';
import { CacheTagLogWriteFailed } from './errors.js';
import './config.js';

export const CACHE_TAG_LOG_TABLE = 'cache_tag_log';

export interface TagLogRow {
  readonly seq: number;
  readonly tag: string;
  readonly stamp: string;
  readonly origin: string;
  readonly createdAt: number;
}

/** A log row as the driver answers it; Postgres answers BIGINT as text. */
export function toTagLogRow(value: unknown): TagLogRow | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const seq = Number(Reflect.get(value, 'seq'));
  const createdAt = Number(Reflect.get(value, 'created_at'));
  const tag: unknown = Reflect.get(value, 'tag');
  const stamp: unknown = Reflect.get(value, 'stamp');
  const origin: unknown = Reflect.get(value, 'origin');
  if (!Number.isSafeInteger(seq) || typeof tag !== 'string' || typeof stamp !== 'string' || typeof origin !== 'string') return undefined;
  return { seq, tag, stamp, origin, createdAt };
}

const COLUMNS = ['seq', 'tag', 'stamp', 'origin', 'created_at'];
// Far below every driver's limit on bound parameters.
const SEQS_PER_READ = 500;
const HOUR_MS = 3_600_000;

const rowsOf = (rows: unknown): TagLogRow[] => (Array.isArray(rows) ? rows.map(toTagLogRow).filter(isDefined) : []);

const missingLog = (connection: string): string =>
  `cache-orm: cache_tag_log is missing on connection ${connection}; other processes will not see its invalidations. Declare @Migration(<connection>) on a subclass of CacheTagLog_2026_11_17_00_00_00 (docs/cache-orm/03-tag-log.md)`;

export interface TagLogConnection {
  readonly driver: OrmDriver;
  /** Named by a cacheable model or by cache.orm.tagLog.connection; the others are read in case a router writes there. */
  readonly declared: boolean;
}

interface Readiness {
  readonly ready: boolean;
  readonly at: number;
}

/** The table cache_tag_log: which connections hold it, whether it is there, and every statement on it. */
@Singleton()
@Injectable()
export class CacheTagLog {
  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Config('cache.orm.tagLog.connection')
  protected ConnectionName: string;

  @Config('cache.orm.tagLog.pollMs')
  protected PollMs: number;

  @Config('cache.orm.tagLog.retentionHours')
  protected RetentionHours: number;

  @Logger('cache')
  protected Log: Log;

  private readiness = new WeakMap<OrmDriver, Readiness>();

  /** The connection of cache.orm.tagLog.connection, where an invalidation outside a write is logged; undefined without an Orm. */
  public connection(): OrmDriver | undefined {
    const orm = this.Container.get(Orm);
    if (!orm) return undefined;
    const driver = orm.Connections.get(this.ConnectionName);
    if (driver === undefined) {
      const known = [...orm.Connections.keys()].join(', ') || 'none';
      throw new CacheConfigError(`cache.orm.tagLog.connection names '${this.ConnectionName}', which is no connection of the Orm (known: ${known}). Name one that holds cache_tag_log; 'default' exists when db.DefaultConnection is set`);
    }
    return driver;
  }

  /**
   * The declared connections, then every other one opened at boot, since a ConnectionRouter may send writes to any of
   * them. One added at run time is left out: a tenant's connection in schema mode writes to the log of its boot connection.
   */
  public connections(): TagLogConnection[] {
    const orm = this.Container.get(Orm);
    if (!orm) return [];
    const names = [this.ConnectionName, ...this.Models.all().map((entry) => entry.connection)];
    const declared = new Set(names.map((name) => orm.Connections.get(name)).filter(isDefined));
    const atBoot = [...orm.Connections.values()].filter((driver) => !driver.Lifecycle.Deferred);
    return [...new Set([...declared, ...atBoot])].map((driver) => ({ driver, declared: declared.has(driver) }));
  }

  /**
   * Whether the connection has its log table; a missing one is checked again at most once per poll interval. `quiet`
   * is for a connection that is not declared. A look-up that fails throws and is not remembered.
   */
  public async ready(driver: OrmDriver, quiet = false): Promise<boolean> {
    const now = Date.now();
    let known = this.readiness.get(driver);
    if (known === undefined || (!known.ready && now - known.at >= this.PollMs)) {
      known = { ready: await this.exists(driver), at: now };
      this.readiness.set(driver, known);
    }
    // Outside the check: the quiet tail refreshes the entry of a routed connection before any append reads it.
    if (!known.ready && !quiet) {
      const connection = String(driver.Options.Name);
      this.Log.warnOnce(`${CACHE_TAG_LOG_TABLE}:${connection}`, { connection }, missingLog(connection));
    }
    return known.ready;
  }

  /** The migration that creates a log ends the wait of `ready()` at once. */
  public created(): void {
    this.readiness = new WeakMap();
  }

  /**
   * One row per bump on `driver`; nothing when its log is missing from the start. Inside a transaction the rows commit or
   * roll back with it, and a failure is a CacheTagLogWriteFailed: a write never commits without its invalidation.
   */
  public async append(driver: OrmDriver, bumps: readonly TagBump[], origin: string): Promise<void> {
    const at = Date.now();
    try {
      if (!(await this.ready(driver))) return;
      await driver
        .insert()
        .into(CACHE_TAG_LOG_TABLE)
        .values(bumps.map((bump) => ({ tag: bump.tag, stamp: bump.version, origin, created_at: at })));
    } catch (error) {
      if (driver.Transactions.Current === undefined) throw error;
      throw new CacheTagLogWriteFailed(
        `cache-orm: appending ${bumps.length} invalidations to cache_tag_log on connection ${String(driver.Options.Name)} failed inside the transaction that wrote them, so that transaction fails too`,
        error,
      );
    }
  }

  public async readAfter(driver: OrmDriver, after: number, limit: number): Promise<TagLogRow[]> {
    return rowsOf(await this.select(driver).where('seq', '>', after).orderBy('seq').take(limit));
  }

  public async readSeqs(driver: OrmDriver, seqs: readonly number[]): Promise<TagLogRow[]> {
    const found: TagLogRow[] = [];
    // spinajs-orm-ignore ORM102: the open gaps are read in chunks to stay under the driver's bound-parameter limit
    for (const part of chunk(seqs, SEQS_PER_READ)) {
      found.push(...rowsOf(await this.select(driver).whereIn('seq', part)));
    }
    return found;
  }

  /** The highest sequence created at or before `at`; 0 when there is none. */
  public async lastSeqBefore(driver: OrmDriver, at: number): Promise<number> {
    const rows = rowsOf(await this.select(driver).where('created_at', '<=', at).orderByDescending('seq').take(1));
    return rows[0]?.seq ?? 0;
  }

  /** Deletes the rows older than cache.orm.tagLog.retentionHours on every log connection; returns how many. */
  public async prune(): Promise<number> {
    const before = Date.now() - this.RetentionHours * HOUR_MS;
    let deleted = 0;
    // spinajs-orm-ignore ORM102: one delete per connection that holds a log
    for (const { driver } of this.connections()) {
      if (!(await this.exists(driver))) continue;
      deleted += rowsAffected(await driver.del().from(CACHE_TAG_LOG_TABLE).where('created_at', '<', before));
    }
    return deleted;
  }

  private select(driver: OrmDriver): SelectQueryBuilder<unknown[]> {
    return driver.select<unknown[]>().from(CACHE_TAG_LOG_TABLE).columns(COLUMNS).onPrimary();
  }

  private async exists(driver: OrmDriver): Promise<boolean> {
    // null for a missing table. Not tableExists(): on Postgres it looks in one schema, not along the search path.
    const columns: unknown = await driver.schema().tableInfo(CACHE_TAG_LOG_TABLE);
    return Array.isArray(columns) && columns.length > 0;
  }
}
