import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import type { ModelBaseClass, Orm, OrmDriver, SingleRelation, TableQueryBuilder } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { DataSubject, PersonalData, PersonalDataScope } from '../../src/index.js';
import { CONFIG, applyDecorator } from './db.js';
import { TestPersonalDataScope } from './scope.js';

// No @Connection or @Model here: bootPooled mounts these on the connection `pooled`.

@DataSubject()
export class PooledUser extends ModelBase<PooledUser> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
  @PersonalData({ category: 'identity' }) public Name: string | null;
}

export class PooledOrder extends ModelBase<PooledOrder> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'address' }) public DeliveryAddress: string | null;
  public Amount: number;
  @BelongsTo(PooledUser, 'UserId', 'Id') public Owner: SingleRelation<PooledUser>;
}

@PersonalData.Model({ erase: 'delete' })
export class PooledNewsletter extends ModelBase<PooledNewsletter> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'contact', erasedValue: '' }) public Email: string;
  @BelongsTo(PooledUser, 'UserId', 'Id') public Subscriber: SingleRelation<PooledUser>;
}

const MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [PooledUser, 'pooled_users'],
  [PooledOrder, 'pooled_orders'],
  [PooledNewsletter, 'pooled_newsletters'],
]);

const TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  pooled_users: (t) => {
    t.string('Email', 128).notNull().unique();
    t.string('Name', 128);
  },
  pooled_orders: (t) => {
    t.int('UserId').notNull();
    t.string('DeliveryAddress', 128);
    t.int('Amount').notNull();
  },
  pooled_newsletters: (t) => {
    t.int('UserId').notNull();
    t.string('Email', 128).notNull();
  },
};

interface Login {
  readonly Host: string;
  readonly Port: number;
  readonly User: string;
  readonly Password: string;
}

export interface PooledServer {
  readonly name: string;
  /** Skips the suite without a server, unless the server's REQUIRED variable is 1, where that fails. */
  require(context: Mocha.Context): Promise<void>;
  /** The options of a connection to `database`, `Database` left out for the server's admin connection. */
  connection(name: string, database?: string): Record<string, unknown>;
  admin(): PostgresOrmDriver | MySqlOrmDriver;
  createDatabase(database: string): string;
  dropDatabase(database: string): string;
  register(container: IContainer): void;
}

/**
 * A bare TCP connect is not enough: a docker port proxy accepts it while the server behind it is down. `greets` reads
 * the server's first bytes: PostgreSQL answers an SSLRequest with 'S' or 'N'; MySQL sends a handshake of protocol 10.
 */
const answers = (login: Login, hello: Buffer | undefined, greets: (reply: Buffer) => boolean): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: login.Host, port: login.Port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => hello && socket.write(hello));
    socket.once('data', (reply: Buffer) => done(greets(reply)));
    socket.once('close', () => done(false));
    socket.once('error', () => done(false));
  });

async function requireServer(context: Mocha.Context, name: string, login: Login, reachable: () => Promise<boolean>, required: string | undefined): Promise<void> {
  if (await reachable()) return;
  if (required) throw new Error(`${required}=1 but ${name} at ${login.Host}:${login.Port} is unreachable`);
  context.skip();
}

// The variables and defaults of the orm-postgres and orm-mysql integration harnesses: the docker servers.
const PG: Login = {
  Host: process.env.ORM_TEST_POSTGRES_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432),
  User: process.env.ORM_TEST_POSTGRES_USER ?? 'postgres',
  Password: process.env.ORM_TEST_POSTGRES_PASSWORD ?? 'postgres',
};

const MYSQL: Login = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};

const POOL = { Min: 2, Max: 4 };

export const POSTGRES: PooledServer = {
  name: 'PostgreSQL',
  require: (context) => requireServer(context, 'PostgreSQL', PG, () => answers(PG, Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]), (r) => r[0] === 0x53 || r[0] === 0x4e), process.env.ORM_TEST_POSTGRES_REQUIRED === '1' ? 'ORM_TEST_POSTGRES_REQUIRED' : undefined),
  connection: (name, database) => ({ Driver: 'orm-driver-postgres', Name: name, ...PG, Database: database ?? 'postgres', Options: { Schema: 'public' }, Pool: POOL }),
  admin: () => DI.child().resolve(PostgresOrmDriver, [{ ...POSTGRES.connection('privacy-pg-admin'), Pool: { Max: 1 } }]),
  createDatabase: (database) => `CREATE DATABASE "${database}"`,
  dropDatabase: (database) => `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`,
  register: (c) => c.register(PostgresOrmDriver).as('orm-driver-postgres'),
};

export const MYSQL_SERVER: PooledServer = {
  name: 'MySQL',
  require: (context) => requireServer(context, 'MySQL', MYSQL, () => answers(MYSQL, undefined, (r) => r.length > 4 && r[4] === 0x0a), process.env.ORM_TEST_MYSQL_REQUIRED === '1' ? 'ORM_TEST_MYSQL_REQUIRED' : undefined),
  connection: (name, database) => ({ Driver: 'orm-driver-mysql', Name: name, ...MYSQL, ...(database ? { Database: database } : {}), Pool: POOL }),
  admin: () => DI.child().resolve(MySqlOrmDriver, [{ ...MYSQL_SERVER.connection('privacy-mysql-admin'), Pool: { Max: 1 } }]),
  createDatabase: (database) => `CREATE DATABASE \`${database}\``,
  dropDatabase: (database) => `DROP DATABASE IF EXISTS \`${database}\``,
  register: (c) => c.register(MySqlOrmDriver).as('orm-driver-mysql'),
};

async function onServer(server: PooledServer, sql: string): Promise<void> {
  const admin = server.admin();
  await admin.connect();
  try {
    await admin.executeOnDb(sql, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}

export interface PooledApp {
  readonly app: TestApp;
  readonly orm: Orm;
  /** The connection `pooled`, on a database of this run's own. */
  readonly driver: OrmDriver;
  dispose(): Promise<void>;
}

/** The sqlite fixture app plus the connection `pooled` on a new database of `server`, dropped by `dispose()`. */
export async function bootPooled(server: PooledServer, register?: (container: IContainer) => void): Promise<PooledApp> {
  const database = `privacy_gv10e_${randomBytes(4).toString('hex')}`;
  await onServer(server, server.createDatabase(database));
  const drop = (): Promise<void> => onServer(server, server.dropDatabase(database));
  let app: TestApp;
  try {
    app = await createTestApp({
      config: { ...CONFIG, db: { ...CONFIG.db, Connections: [...CONFIG.db.Connections, server.connection('pooled', database)] } },
      register: (c) => {
        server.register(c);
        c.register(TestPersonalDataScope).as(PersonalDataScope);
        register?.(c);
      },
    });
  } catch (err) {
    await drop();
    throw err;
  }

  const dispose = async (): Promise<void> => {
    try {
      await app.dispose();
    } finally {
      await drop();
    }
  };

  try {
    for (const [model, table] of MODELS) {
      applyDecorator(Connection('pooled'), model);
      applyDecorator(Model(table), model);
    }
    const { orm } = await migrateTestDatabase(app.container);
    const driver = orm.Connections.get('pooled');
    if (!driver) throw new Error('bootPooled: no pooled connection');
    for (const [table, columns] of Object.entries(TABLES)) {
      await driver.schema().createTable(table, (t) => {
        t.int('Id').primaryKey().autoIncrement();
        columns(t);
      });
    }
    await orm.reloadTableInfo();
    return { app, orm, driver, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}
