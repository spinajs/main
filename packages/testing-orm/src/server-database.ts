import { randomBytes } from 'node:crypto';
import { DI } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';

import { migrateIn } from './database.js';
import type { TestDatabase, TestDatabaseOptions } from './database.js';
import { resetFactorySequences } from './factory.js';

export interface TestServerDatabaseOptions extends Pick<TestDatabaseOptions, 'connection' | 'migrate'> {
  server: 'postgres' | 'mysql';
}

const SERVERS = {
  postgres: {
    driver: async () => (await import('@spinajs/orm-postgres')).PostgresOrmDriver,
    defaults: { port: '15432', user: 'postgres', password: 'postgres' },
    systemDatabase: 'postgres',
    // As an application sets it: authz-orm refuses a connection with jit on.
    afterCreate: (name: string) => [`ALTER DATABASE "${name}" SET jit = off`],
    // FORCE: the server may still be closing the sessions of the disposed app.
    drop: (name: string) => `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
  },
  mysql: {
    driver: async () => (await import('@spinajs/orm-mysql')).MySqlOrmDriver,
    defaults: { port: '13306', user: 'root', password: 'root' },
    // Every user may open it, also one with rights on `tdb_%` only.
    systemDatabase: 'information_schema',
    afterCreate: () => [],
    drop: (name: string) => `DROP DATABASE IF EXISTS \`${name}\``,
  },
};

/** A server that many suites share can be slow to let a connection in. */
const ACQUIRE_TIMEOUT = 15000;

/**
 * A new, empty database on a running PostgreSQL or MySQL server, for one test app; `dispose()` drops it. `undefined`
 * when no server answers; with `ORM_TEST_POSTGRES_REQUIRED=1` or `ORM_TEST_MYSQL_REQUIRED=1` that is an error. A server
 * that refuses the connection, as for a wrong password, always is one. Call it before creating the app that uses it.
 */
export async function testServerDatabase(options: TestServerDatabaseOptions): Promise<TestDatabase | undefined> {
  resetFactorySequences();

  const { server } = options;
  const { driver, defaults, systemDatabase, afterCreate, drop } = SERVERS[server];
  const variable = (name: string) => `ORM_TEST_${server.toUpperCase()}_${name}`;
  const env = (name: string, fallback: string) => process.env[variable(name)] ?? fallback;
  const address = {
    Driver: `orm-driver-${server}`,
    Host: env('HOST', '127.0.0.1'),
    Port: Number(env('PORT', defaults.port)),
    User: env('USER', defaults.user),
    Password: env('PASSWORD', defaults.password),
  };

  const type = await driver();
  const connectAdmin = async () => {
    const admin = await DI.child().resolve(type, [{ ...address, Name: 'testing-orm-admin', Database: systemDatabase, Pool: { Max: 1, AcquireTimeout: ACQUIRE_TIMEOUT } }]);
    await admin.connect();
    return admin;
  };

  let admin: Awaited<ReturnType<typeof connectAdmin>>;
  try {
    admin = await connectAdmin();
  } catch (err) {
    if (serverAnswered(err)) {
      throw err;
    }

    const message = `the ${server} test server at ${address.Host}:${address.Port} does not answer`;
    if (env('REQUIRED', '0') === '1') {
      throw new IOFail(`${message} and ${variable('REQUIRED')} is 1`, err);
    }

    console.warn(`      ${message}: ${reasonOf(err)}`);
    return undefined;
  }

  const name = `tdb_${process.pid}_${randomBytes(4).toString('hex')}`;
  try {
    await admin.schema().createDatabase(name);
    for (const statement of afterCreate(name)) {
      await admin.executeOnDb(statement, [], QueryContext.Schema);
    }
  } finally {
    await admin.disconnect();
  }

  return {
    config: { ...address, Name: options.connection ?? 'default', Database: name, ...(options.migrate === false ? { Migration: { Check: 'off' } } : {}) },
    migrate: migrateIn,
    dispose: async () => {
      const connection = await connectAdmin();
      try {
        await connection.executeOnDb(drop(name), [], QueryContext.Schema);
      } finally {
        await connection.disconnect();
      }
    },
  };
}

/** Only an error the server sent has a `severity` (pg) or a `sqlState` (mysql2, empty before the handshake). */
function serverAnswered(err: unknown): boolean {
  return err instanceof Error && ('severity' in err || 'sqlState' in err);
}

/** A host with several addresses, such as `localhost`, fails with an AggregateError: no message, only a code. */
function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message || ('code' in err ? String(err.code) : err.name) : String(err);
}
