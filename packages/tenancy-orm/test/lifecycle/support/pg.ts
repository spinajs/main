import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import '../../../src/index.js';
import './schema-models.js';
import { SILENT } from './app.js';

// The variables and defaults of orm-postgres's integration harness: the docker server on 15432.
export const PG = {
  Host: process.env.ORM_TEST_POSTGRES_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432),
  User: process.env.ORM_TEST_POSTGRES_USER ?? 'postgres',
  Password: process.env.ORM_TEST_POSTGRES_PASSWORD ?? 'postgres',
};

const REQUIRED = process.env.ORM_TEST_POSTGRES_REQUIRED === '1';

// A bare TCP connect is not enough: a docker port proxy accepts it while the server behind it is down. A PostgreSQL
// server answers an SSLRequest with one byte, 'S' or 'N'.
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);

const reachable = (): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: PG.Host, port: PG.Port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => socket.write(SSL_REQUEST));
    socket.once('data', (reply: Buffer) => done(reply[0] === 0x53 || reply[0] === 0x4e));
    socket.once('close', () => done(false));
    socket.once('error', () => done(false));
  });

/** Skips the suite without a server, unless ORM_TEST_POSTGRES_REQUIRED=1 (CI, the branch gate), where that fails. */
export async function requirePostgres(context: Mocha.Context): Promise<void> {
  if (await reachable()) return;
  if (REQUIRED) throw new Error(`ORM_TEST_POSTGRES_REQUIRED=1 but PostgreSQL at ${PG.Host}:${PG.Port} is unreachable`);
  context.skip();
}

async function onServer(sql: string): Promise<void> {
  const admin = await DI.child().resolve(PostgresOrmDriver, [{ Name: 'tenancy-orm-pg-admin', Driver: 'orm-driver-postgres', ...PG, Database: 'postgres', Pool: { Max: 1 } }]);
  await admin.connect();
  try {
    await admin.executeOnDb(sql, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}

export interface PgSchemaApp {
  readonly app: TestApp;
  readonly orm: Orm;
  /** The base connection `lcp`, on a database of this suite's own, shared schema `public`. */
  readonly base: PostgresOrmDriver;
  dispose(): Promise<void>;
}

/** `bootSchemaApp` on PostgreSQL: a new database, dropped by `dispose()`; the server itself is never started or stopped. */
export async function bootPgSchemaApp(tenancy: Record<string, unknown> = {}, register?: (container: IContainer) => void): Promise<PgSchemaApp> {
  const database = `tl_${process.pid}_${randomBytes(4).toString('hex')}`;
  await onServer(`CREATE DATABASE "${database}"`);
  const connection = { Driver: 'orm-driver-postgres', Name: 'lcp', ...PG, Database: database, Options: { Schema: 'public' } };
  const app = await createTestApp({
    config: {
      logger: SILENT,
      db: { DefaultConnection: 'lcp', StrictTableCheck: false, Connections: [connection], Aliases: { tenancy: 'lcp' } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, lifecycle: { drainMs: 0 }, ...tenancy },
    },
    register: (c) => {
      c.register(PostgresOrmDriver).as('orm-driver-postgres');
      register?.(c);
    },
  });

  const dispose = async (): Promise<void> => {
    await app.dispose();
    await onServer(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  };

  try {
    const { orm } = await migrateTestDatabase(app.container);
    const base = orm.Connections.get('lcp');
    if (!(base instanceof PostgresOrmDriver)) throw new Error('the test database is not a PostgreSQL connection');
    return { app, orm, base, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}
