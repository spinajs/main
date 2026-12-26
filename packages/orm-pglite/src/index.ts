import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite, type PGliteOptions } from '@electric-sql/pglite';
import { Injectable, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { ConnectionState, MigrationLock, OrmException, QueryContext, SqlDialect, type IDriverOptions, type ISupportedFeature, type OrmDriver } from '@spinajs/orm';
import { PostgresMigrationLock, PostgresOrmDriver, hasSearchPathList, pgEscapeIdentifier, searchPathOf, searchPathSql } from '@spinajs/orm-postgres';
import type pg from 'pg';

import { PglitePool, PglitePoolView, pgCompatibleParsers } from './pool-adapter.js';
import { acquireSharedPglite } from './shared.js';
import { PGLITE_SQL_DIALECT } from './sql-dialect.js';

export * from './pool-adapter.js';
export * from './shared.js';
export { PGLITE_SQL_DIALECT } from './sql-dialect.js';

/** `Options` of a PGlite connection entry. */
export interface IPgliteDriverOptions {
  /**
   * One schema: created when missing and made the session's search_path, as `Options.Schema` does on a server. A list:
   * the search path in order; nothing is created.
   */
  Schema?: string | string[];
  /** A `dumpDataDir()` tarball to start from: a file path ( JSON-safe ) or the Blob itself. */
  LoadDataDir?: string | Blob;
  /** PGlite's relaxedDurability: a query does not wait for the file system flush. */
  RelaxedDurability?: boolean;
  /** The name of a process-wide PGlite instance to share ( created on first use ); this connection runs in `Schema`, default `public`. */
  Shared?: string;
}

/**
 * The postgres driver over an in-process PGlite: every compiler and converter of `PostgresOrmDriver` runs unchanged,
 * against one session. `Filename` is a data directory to keep the database in; unset or `:memory:`, it lives in memory.
 */
@SqlDialect(PGLITE_SQL_DIALECT)
@Injectable('orm-driver-pglite')
@NewInstance()
export class PgliteOrmDriver extends PostgresOrmDriver {
  public supportedFeatures(): ISupportedFeature {
    // One session: a second outermost transaction waits for the first instead of for the client it holds.
    // pg-cursor needs a socket client, so the parent reports no streaming for this pool; executeStreamOnDb is PGlite's own cursor.
    return { ...super.supportedFeatures(), concurrentTransactions: false, streaming: true };
  }

  /**
   * A WITH HOLD cursor outlives the statement that declares it, so the one session is free between batches and the
   * loop body may query it (a batched populate does). PGlite materializes the whole result when the DECLARE commits.
   */
  public async *executeStreamOnDb(stmt: string, params: unknown[], options: { batchSize: number }): AsyncGenerator<unknown> {
    // Per stream, not per driver: connections that share one instance (Options.Shared) share its cursor names.
    const cursor = `spinajs_stream_${randomUUID().replaceAll('-', '')}`;

    await this.executeOnDb(`DECLARE ${cursor} NO SCROLL CURSOR WITH HOLD FOR ${stmt}`, params, QueryContext.Select);
    let failed = false;
    try {
      for (;;) {
        const rows: unknown[] = await this.executeOnDb(`FETCH ${options.batchSize} FROM ${cursor}`, [], QueryContext.Select);
        if (rows.length === 0) {
          return;
        }
        yield* rows;
      }
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      const closed: Promise<unknown> = this.executeOnDb(`CLOSE ${cursor}`, [], QueryContext.Select);
      // the FETCH error is the one to report: a CLOSE that fails after it must not replace it
      await (failed ? closed.catch(() => undefined) : closed);
    }
  }

  public resolve(): void {
    super.resolve();
    // The postgres session lock holds a second session beside the pool; an in-process PGlite has only one, so the
    // lock-table row the base driver registers stays the lock.
    this.Container.unregister(MigrationLock, PostgresMigrationLock);
  }

  public async connect(): Promise<OrmDriver> {
    await this.closePool();

    const options = (this.Options.Options ?? {}) as IPgliteDriverOptions;
    if (options.Shared) {
      await this.connectShared(options.Shared, searchPathOf(this.Options) ?? ['public'], !hasSearchPathList(this.Options));
    } else {
      await this.connectOwn(options);
    }

    this.Lifecycle.setState(ConnectionState.Connected);
    return this;
  }

  /** Never waits for the session: a busy one is alive, and a health check that calls it dead replaces the database under its transaction. */
  public ping(): Promise<boolean> {
    return Promise.resolve(this.Pool !== undefined && !this.Pool.ended);
  }

  public async disconnect(): Promise<OrmDriver> {
    this.Lifecycle.stopHealthCheck();
    this.Lifecycle.setState(ConnectionState.Disconnected);
    await this.closePool();
    return this;
  }

  public optionsForSchemas(schemas: readonly string[], options: IDriverOptions = this.Options): IDriverOptions {
    const extra: unknown = options.Options;
    const shared: unknown = extra !== null && typeof extra === 'object' ? Reflect.get(extra, 'Shared') : undefined;
    if (typeof shared !== 'string' || shared === '') {
      throw new NotSupported(`driver ${this.constructor.name} cannot set the schemas of connection ${options.Name}: it names no Options.Shared, and a PGlite instance of its own cannot be opened a second time`);
    }

    return super.optionsForSchemas(schemas, options);
  }

  /** The database as a tarball for `Options.LoadDataDir`. Waits for the session, so never call it inside a transaction. */
  public async dumpDataDir(): Promise<Blob> {
    const pool = this.Pool as unknown as PglitePool | PglitePoolView | undefined;
    if (!pool) {
      throw new OrmException(`connection ${this.Options.Name} is not connected`);
    }

    return pool.dumpDataDir();
  }

  // A reconnect would replace this database with an empty one.
  public isRetryableError(_err: unknown): boolean {
    return false;
  }

  private async connectOwn(options: IPgliteDriverOptions): Promise<void> {
    const db = await PGlite.create(await this.pgliteOptions(options));

    try {
      // A server session gets both from the pool's connection options.
      await db.exec(`SET TimeZone TO 'UTC'`);
      const path = searchPathOf(this.Options);
      if (path) {
        const create = hasSearchPathList(this.Options) ? '' : `CREATE SCHEMA IF NOT EXISTS ${pgEscapeIdentifier(path[0])}; `;
        await db.exec(`${create}SET search_path TO ${searchPathSql(path)}`);
      }

      this.Pool = new PglitePool(db, await pgCompatibleParsers(db), this.Lifecycle.resolvedPoolOptions().AcquireTimeout) as unknown as pg.Pool;
    } catch (err) {
      await db.close();
      throw err;
    }
  }

  private async connectShared(name: string, path: readonly string[], create: boolean): Promise<void> {
    const { pool, release } = await acquireSharedPglite(name, this.Lifecycle.resolvedPoolOptions().AcquireTimeout);

    try {
      if (create) {
        const client = await pool.connect();
        try {
          await client.query(`CREATE SCHEMA IF NOT EXISTS ${pgEscapeIdentifier(path[0])}`);
        } finally {
          client.release();
        }
      }
    } catch (err) {
      release();
      throw err;
    }

    this.Pool = new PglitePoolView(pool, searchPathSql(path), release) as unknown as pg.Pool;
  }

  private async closePool(): Promise<void> {
    const previous = this.Pool as unknown as PglitePool | PglitePoolView | undefined;
    this.Pool = undefined as unknown as pg.Pool;
    await previous?.end();
  }

  private async pgliteOptions(options: IPgliteDriverOptions): Promise<PGliteOptions> {
    const filename = this.Options.Filename;
    const loadDataDir = typeof options.LoadDataDir === 'string' ? new Blob([new Uint8Array(await readFile(options.LoadDataDir))]) : options.LoadDataDir;

    return {
      ...(filename && filename !== ':memory:' ? { dataDir: filename } : {}),
      ...(loadDataDir ? { loadDataDir } : {}),
      relaxedDurability: options.RelaxedDurability ?? false,
    };
  }
}
