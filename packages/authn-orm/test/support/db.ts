/** An app over the stores of this package, on a migrated database: SQLite, PGlite, or a throwaway one on a Postgres server. */
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import '@spinajs/log';
import { QueryContext } from '@spinajs/orm';
import type { Orm, OrmDriver, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { randomBytes } from 'node:crypto';

import '../../src/migrations/index.js';

export type DbKind = 'sqlite' | 'pglite' | 'postgres';

/** PGlite has one session, so only the server shows what two connections do to each other. */
export const DB_KINDS: DbKind[] = ['sqlite', 'pglite', 'postgres'];

const SILENT_LOGGER = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const PG_SERVER = { Host: '127.0.0.1', Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432), User: 'postgres', Password: 'postgres' };
/** The shared server can be slow to answer while other suites load it. */
const PG_ACQUIRE_TIMEOUT = 15000;

export type Database = Pick<TestDatabase, 'config' | 'dispose'>;

export interface TestDb {
  kind: DbKind;
  orm: Orm;
  migrator: OrmMigrator;
  /** Resolve stores from it. */
  container: IContainer;
  /** The `'default'` connection, which the migrations and stores use. */
  driver: OrmDriver;
  dispose(): Promise<void>;
}

export interface BootOptions {
  config?: Record<string, unknown>;
  /** A database of `createDatabase` to boot on; `dispose()` leaves it in place. */
  database?: Database;
}

/** Runs plain SQL (`?` placeholders); `executeOnDb` lives on the SQL drivers, not on `OrmDriver`. */
export function rawQuery(driver: OrmDriver, sql: string, bindings: unknown[] = [], context: QueryContext = QueryContext.Select): Promise<any> {
  return (driver as unknown as { executeOnDb(sql: string, bindings: unknown[], context: QueryContext): Promise<any> }).executeOnDb(sql, bindings, context);
}

async function withServer<T>(run: (admin: OrmDriver) => PromiseLike<T>): Promise<T> {
  const admin = await DI.child().resolve<OrmDriver>(PostgresOrmDriver, [{ Name: 'authn-orm-admin', Driver: 'orm-driver-postgres', ...PG_SERVER, Database: 'test', Pool: { Max: 1, AcquireTimeout: PG_ACQUIRE_TIMEOUT } }]);
  await admin.connect();
  try {
    return await run(admin);
  } finally {
    await admin.disconnect();
  }
}

/** Without a Postgres server it skips the calling suite, or throws when `N4_REQUIRE_PG=1`. */
async function createServerDatabase(ctx: Mocha.Context, suite: string): Promise<Database> {
  const name = `n4_${suite}_${randomBytes(4).toString('hex')}`;
  try {
    await withServer((admin) => admin.schema().createDatabase(name));
  } catch (err) {
    const where = `Postgres at ${PG_SERVER.Host}:${PG_SERVER.Port} gives no database`;
    if (process.env.N4_REQUIRE_PG === '1') throw new Error(`${where} and N4_REQUIRE_PG=1: ${(err as Error).message}`);
    console.warn(`      ${where}, suite skipped (set N4_REQUIRE_PG=1 to fail instead)`);
    ctx.skip();
  }
  return {
    config: { Name: 'default', Driver: 'orm-driver-postgres', ...PG_SERVER, Database: name, Pool: { AcquireTimeout: PG_ACQUIRE_TIMEOUT } },
    dispose: () => withServer((admin) => rawQuery(admin, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`, [], QueryContext.Schema)),
  };
}

/** Call from a `before()` hook. */
export function createDatabase(ctx: Mocha.Context, kind: DbKind, suite: string): Promise<Database> {
  return kind === 'postgres' ? createServerDatabase(ctx, suite) : createTestDatabase({ dialect: kind });
}

/** Call from a `before()` hook; see {@link createDatabase}. */
export async function bootDb(ctx: Mocha.Context, kind: DbKind, suite: string, options: BootOptions = {}): Promise<TestDb> {
  return bootOn(options.database ?? (await createDatabase(ctx, kind, suite)), kind, options);
}

export async function bootSqlite(): Promise<TestDb> {
  return bootOn(await createTestDatabase({ dialect: 'sqlite' }), 'sqlite');
}

async function bootOn(database: Database, kind: DbKind, options: BootOptions = {}): Promise<TestDb> {
  const app = await createTestApp({
    scope: 'child',
    schemas: [AUTHN_CONFIGURATION_SCHEMA],
    config: { ...options.config, logger: SILENT_LOGGER, db: { DefaultConnection: 'default', Connections: [database.config] } },
  });
  const dispose = async () => {
    await app.dispose();
    if (!options.database) await database.dispose();
  };
  try {
    const { orm, migrator } = await migrateTestDatabase(app.container);
    return { kind, orm, migrator, container: app.container, driver: orm.Connections.get('default')!, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}
