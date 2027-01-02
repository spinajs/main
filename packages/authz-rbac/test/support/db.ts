/** Test DB fixture: boots an Orm in a child DI container on sqlite `:memory:` or on a throwaway Postgres database. */
import { AUTHZ_CONFIGURATION_SCHEMA } from '@spinajs/authz';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, IContainer } from '@spinajs/di';
import '@spinajs/log';
import { Orm, OrmDriver, OrmMigrator, QueryContext, resolveMigrationTool } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
// Types only: the drivers load where their dialect runs.
import type { MySqlOrmDriver } from '@spinajs/orm-mysql';
import type { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { randomBytes } from 'node:crypto';

export type DbKind = 'sqlite' | 'postgres';

export type Dialect = DbKind | 'pglite' | 'mysql';

export const DB_KINDS: DbKind[] = ['sqlite', 'postgres'];

/** Every dialect, for the suites that round-trip stored values through each. */
export const ALL_DB_KINDS: Dialect[] = ['sqlite', 'pglite', 'postgres', 'mysql'];

const MYSQL_SERVER = { Host: '127.0.0.1', Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306), User: 'root', Password: 'root' };

export const PG_SERVER = { Host: '127.0.0.1', Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432), User: 'postgres', Password: 'postgres', Database: 'test' };

/** The shared server can be slow to answer while other lanes load it. */
export const PG_ACQUIRE_TIMEOUT = 15000;

export interface TestDb<K extends Dialect = DbKind> {
  kind: K;
  orm: Orm;
  /** Resolved in the same container; it ran the boot pass. */
  migrator: OrmMigrator;
  /** The child container the Orm was resolved in; resolve stores from it. */
  container: IContainer;
  /** The default connection; db.Aliases.authz names it unless `authzOnSecond`. */
  driver: OrmDriver;
  /** Postgres only: the database created for this run. */
  database?: string;
  /** With `second: true`: another SQLite `:memory:` connection, without migrations. */
  second?: OrmDriver;
  dispose(): Promise<void>;
}

export interface BootOptions {
  /** Run migrateTestDatabase(); default true. `false` also boots with db.StrictTableCheck off: those suites create or seed the authz tables after the boot. */
  migrate?: boolean;
  /** Also boot a second connection (`TestDb.second`). */
  second?: boolean;
  /** With `second`: db.Aliases.authz names the second connection, which then migrates at boot unless `migrate` is false. */
  authzOnSecond?: boolean;
  /** MySQL with `second`: the second connection is another database of the same server, both connections one `SharedServer`. */
  sharedServer?: boolean;
}

function configurationFor(connection: Record<string, unknown>, extra: Record<string, unknown>[], authz: string | undefined, strictTables: boolean) {
  return class TestDbConfiguration extends FrameworkConfiguration {
    public async resolve(): Promise<void> {
      await super.resolve();

      // replaced, not merged: package configs must not add connections here
      const config = this.Config as Record<string, unknown>;
      const db = (config.db ?? {}) as { Aliases?: Record<string, string> };
      config.db = { ...db, DefaultConnection: connection.Name, Connections: [connection, ...extra], StrictTableCheck: strictTables, ...(authz ? { Aliases: { ...db.Aliases, authz } } : {}) };
    }
  };
}

/** Runs plain SQL (`?` placeholders); `executeOnDb` lives on the SQL drivers, not on `OrmDriver`. */
export function rawQuery(driver: OrmDriver, sql: string, bindings: unknown[] = [], context: QueryContext = QueryContext.Select): Promise<any> {
  return (driver as unknown as { executeOnDb(sql: string, bindings: unknown[], context: QueryContext): Promise<any> }).executeOnDb(sql, bindings, context);
}

async function adminDriver(): Promise<OrmDriver> {
  const container = DI.child();
  const driver = await container.resolve<OrmDriver>(PostgresOrmDriver, [{ Name: 'l2-pg-admin', Driver: 'orm-driver-postgres', ...PG_SERVER, Pool: { Max: 1, AcquireTimeout: PG_ACQUIRE_TIMEOUT } }]);
  await driver.connect();
  return driver;
}

/** Runs `sql` on the MySQL test server without a database; skips the calling suite when the server is unreachable, unless ORM_TEST_REQUIRE_MYSQL=1. */
async function mysqlAdmin(ctx: Mocha.Context, sql: string): Promise<void> {
  const { MySqlOrmDriver } = await import('@spinajs/orm-mysql');
  const admin = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'l2-mysql-admin', Driver: 'orm-driver-mysql', ...MYSQL_SERVER, Pool: { Max: 1 } }]);
  try {
    await admin.connect();
  } catch (err) {
    if (process.env.ORM_TEST_REQUIRE_MYSQL === '1') throw new Error(`MySQL at ${MYSQL_SERVER.Host}:${MYSQL_SERVER.Port} is unreachable and ORM_TEST_REQUIRE_MYSQL=1: ${(err as Error).message}`, { cause: err });
    console.warn(`      MySQL at ${MYSQL_SERVER.Host}:${MYSQL_SERVER.Port} is unreachable, suite skipped: ${(err as Error).message}`);
    ctx.skip();
  }
  try {
    await rawQuery(admin, sql, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}

/** The connection of a dialect other than Postgres, with the driver class it needs; MySQL gets a database of its own. */
async function otherConnection(ctx: Mocha.Context, kind: Exclude<Dialect, 'postgres'>, name: string): Promise<{ connection: Record<string, unknown>; driver: typeof SqliteOrmDriver | typeof PgliteOrmDriver | typeof MySqlOrmDriver; drop?: string }> {
  if (kind === 'pglite') return { connection: { Name: name, Driver: 'orm-driver-pglite', Filename: ':memory:' }, driver: (await import('@spinajs/orm-pglite')).PgliteOrmDriver };
  if (kind === 'mysql') {
    const database = `l2_${randomBytes(4).toString('hex')}`;
    await mysqlAdmin(ctx, `CREATE DATABASE ${database}`);
    return { connection: { Name: name, Driver: 'orm-driver-mysql', ...MYSQL_SERVER, Database: database }, driver: (await import('@spinajs/orm-mysql')).MySqlOrmDriver, drop: database };
  }
  return { connection: { Name: name, Driver: 'orm-driver-sqlite', Filename: ':memory:' }, driver: SqliteOrmDriver };
}

/**
 * Throws when Postgres is unreachable and `L2_REQUIRE_PG=1`; otherwise skips the calling suite.
 */
export async function requirePostgres(ctx: Mocha.Context): Promise<void> {
  try {
    const admin = await adminDriver();
    await admin.disconnect();
  } catch (err) {
    if (process.env.L2_REQUIRE_PG === '1') {
      throw new Error(`Postgres at ${PG_SERVER.Host}:${PG_SERVER.Port} is unreachable and L2_REQUIRE_PG=1: ${(err as Error).message}`);
    }

    console.warn(`      Postgres at ${PG_SERVER.Host}:${PG_SERVER.Port} is unreachable, suite skipped (set L2_REQUIRE_PG=1 to fail instead)`);
    ctx.skip();
  }
}

export async function createPgDatabase(suite: string): Promise<string> {
  const name = `l2_${suite}_${randomBytes(4).toString('hex')}`;
  const admin = await adminDriver();

  try {
    await admin.schema().createDatabase(name);
    // authz-orm refuses a connection with jit on unless authz.orm.allowJit; a host turns jit off like this.
    await rawQuery(admin, `ALTER DATABASE "${name}" SET jit = off`, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }

  return name;
}

export async function dropPgDatabase(name: string): Promise<void> {
  const admin = await adminDriver();

  try {
    await rawQuery(admin, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}

/**
 * Call from a `before()` hook. For Postgres, skips the suite (see {@link requirePostgres}) and
 * creates a database named after `suite`, dropped again by `dispose()`.
 */
export async function bootDb<K extends Dialect>(ctx: Mocha.Context, kind: K, suite: string, options: BootOptions = {}): Promise<TestDb<K>> {
  const migrate = options.migrate ?? true;
  let database: string | undefined;
  let connection: Record<string, unknown>;
  let mysqlDatabase: string | undefined;
  let other: typeof SqliteOrmDriver | typeof PgliteOrmDriver | typeof MySqlOrmDriver = SqliteOrmDriver;

  if (kind === 'postgres') {
    await requirePostgres(ctx);
    database = await createPgDatabase(suite);
    connection = { Name: `l2-${suite}`, Driver: 'orm-driver-postgres', ...PG_SERVER, Database: database, Pool: { AcquireTimeout: PG_ACQUIRE_TIMEOUT } };
  } else {
    const c = await otherConnection(ctx, kind, `l2-${suite}`);
    connection = c.connection;
    other = c.driver;
    mysqlDatabase = c.drop;
  }

  const container: IContainer = DI.child();
  const secondName = `l2-${suite}-second`;
  let secondDatabase: string | undefined;
  let second: Record<string, unknown>[] = options.second ? [{ Name: secondName, Driver: 'orm-driver-sqlite', Filename: ':memory:' }] : [];
  if (options.second && options.sharedServer && kind === 'mysql') {
    secondDatabase = `${String(connection.Database)}_b`;
    await mysqlAdmin(ctx, `CREATE DATABASE ${secondDatabase}`);
    // The session collation stays the server's default until orm-mysql sets it (v4-orm-mysql-session-collation):
    // mysql2's own default makes CAST(id AS CHAR) = scope_id an illegal mix of collations.
    const shared = { SharedServer: 'mysql', Encoding: 'UTF8MB4_0900_AI_CI' };
    connection = { ...connection, ...shared };
    second = [{ ...connection, Name: secondName, Database: secondDatabase }];
  }
  // The test database boots as an app does, against the core schema.
  container.register(AUTHZ_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
  container.register(configurationFor(connection, second, options.authzOnSecond ? secondName : undefined, migrate)).as(Configuration);
  container.register(SqliteOrmDriver).as('orm-driver-sqlite');
  container.register(PostgresOrmDriver).as('orm-driver-postgres');
  if (kind === 'pglite' || kind === 'mysql') container.register(other).as(`orm-driver-${kind}`);

  let orm: Orm;
  let migrator: OrmMigrator;

  try {
    await container.resolve(Configuration);
    if (migrate) {
      ({ orm, migrator } = await migrateTestDatabase(container));
    } else {
      migrator = await resolveMigrationTool(container);
      orm = await container.resolve(Orm);
    }
  } catch (err) {
    if (database) {
      await dropPgDatabase(database);
    }
    for (const name of [mysqlDatabase, secondDatabase]) if (name) await mysqlAdmin(ctx, `DROP DATABASE IF EXISTS ${name}`);
    throw err;
  }

  return {
    kind,
    orm,
    migrator,
    container,
    driver: orm.Connections.get('default')!,
    second: second.length > 0 ? orm.Connections.get(secondName) : undefined,
    database,
    dispose: async () => {
      await orm.dispose();

      if (database) {
        await dropPgDatabase(database);
      }
      for (const name of [mysqlDatabase, secondDatabase]) if (name) await mysqlAdmin(ctx, `DROP DATABASE IF EXISTS ${name}`);
    },
  };
}
