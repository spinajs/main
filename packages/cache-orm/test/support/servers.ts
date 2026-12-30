import '@spinajs/orm-mysql';
import '@spinajs/orm-postgres';
import { createConnection } from 'node:net';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { Cacheable } from '../../src/index.js';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp, sqlite } from './app.js';

export const ISO_TABLE = 'cache_orm_iso_doctor';

@Connection('iso')
@Model(ISO_TABLE)
@Cacheable({ ttl: '1m', partitionBy: ['Shift'] })
export class IsoDoctor extends ModelBase<IsoDoctor> {
  @Primary()
  public Id!: number;

  public Shift!: number;

  public OnCall!: number;

  public Name!: string;
}

/** A model whose key, and so the tag of its rows, is a text of the application. */
@Connection('iso')
@Model('cache_orm_iso_ward')
@Cacheable({ ttl: '1m' })
export class IsoWard extends ModelBase<IsoWard> {
  @Primary()
  public Name!: string;
}

export interface Server {
  readonly label: string;
  readonly required: boolean;
  readonly host: string;
  readonly port: number;
  /** What the client sends first; the server answers it, or greets an empty one. */
  readonly hello: Uint8Array;
  readonly connection: Record<string, unknown>;
  /** Runs once before the suite, when the server answers. */
  readonly prepare?: () => Promise<void>;
}

const env = (name: string, fallback: string): string => process.env[name] ?? fallback;
const MIGRATION = { Table: 'cache_orm_iso_migrations' };

export const POSTGRES: Server = {
  label: 'PostgreSQL',
  required: env('ORM_TEST_POSTGRES_REQUIRED', '0') === '1',
  host: env('ORM_TEST_POSTGRES_HOST', '127.0.0.1'),
  port: Number(env('ORM_TEST_POSTGRES_PORT', '15432')),
  // SSLRequest: the server answers one byte, S or N
  hello: Uint8Array.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]),
  connection: {
    Driver: 'orm-driver-postgres',
    Name: 'iso',
    Host: env('ORM_TEST_POSTGRES_HOST', '127.0.0.1'),
    Port: Number(env('ORM_TEST_POSTGRES_PORT', '15432')),
    User: env('ORM_TEST_POSTGRES_USER', 'postgres'),
    Password: env('ORM_TEST_POSTGRES_PASSWORD', 'postgres'),
    Database: env('ORM_TEST_POSTGRES_DATABASE', 'test'),
    Pool: { Max: 4 },
    Migration: MIGRATION,
  },
};

export const MYSQL: Server = {
  label: 'MySQL',
  required: env('ORM_TEST_MYSQL_REQUIRED', '0') === '1',
  host: env('ORM_TEST_MYSQL_HOST', '127.0.0.1'),
  port: Number(env('ORM_TEST_MYSQL_PORT', '13306')),
  hello: new Uint8Array(),
  connection: {
    Driver: 'orm-driver-mysql',
    Name: 'iso',
    Host: env('ORM_TEST_MYSQL_HOST', '127.0.0.1'),
    Port: Number(env('ORM_TEST_MYSQL_PORT', '13306')),
    User: env('ORM_TEST_MYSQL_USER', 'root'),
    Password: env('ORM_TEST_MYSQL_PASSWORD', 'root'),
    Database: env('ORM_TEST_MYSQL_DATABASE', 'test'),
    Pool: { Max: 4 },
    Migration: MIGRATION,
  },
};

const LATIN1_DATABASE = 'cache_orm_latin1';

/** The default of MySQL 5.7: a column that names no character set cannot hold every text. */
export const MYSQL_LATIN1: Server = {
  ...MYSQL,
  label: 'MySQL with a latin1 database',
  connection: { ...MYSQL.connection, Database: LATIN1_DATABASE },
  prepare: async () => {
    const app = await bootCacheApp({ db: serverDb(MYSQL) });
    try {
      await isoDriver().schema().createDatabase(LATIN1_DATABASE).ifNotExists().charset('latin1');
    } finally {
      await app.dispose();
    }
  },
};

/** The test models' sqlite connection stays the default; the server is the connection `iso`. */
const serverDb = (server: Server): Record<string, unknown> => ({
  DefaultConnection: 'main',
  StrictTableCheck: false,
  Connections: [sqlite('main'), server.connection],
});

/** True once the server itself answers: a port proxy whose server is down accepts the connection and closes it. */
function reachable(server: Server): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: server.host, port: server.port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => {
      if (server.hello.length > 0) socket.write(server.hello);
    });
    socket.once('data', () => done(true));
    socket.once('close', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** A suite with an application per test; skipped when the server does not answer, unless ORM_TEST_<SERVER>_REQUIRED is 1. */
export function onServer(server: Server, title: string, body: () => void, transport?: string): void {
  describe(`${title} on ${server.label}`, function () {
    this.timeout(30_000);

    let app: TestApp | undefined;

    before(async function () {
      if (await reachable(server)) return server.prepare?.();
      if (server.required) throw new Error(`${server.label} at ${server.host}:${server.port} does not answer`);
      this.skip();
    });

    beforeEach(async () => {
      app = await bootCacheApp({ db: serverDb(server), transport });
    });

    afterEach(async () => {
      await app?.dispose();
    });

    body();
  });
}

export function isoDriver(): OrmDriver {
  const driver = DI.get(Orm)?.Connections.get('iso');
  if (driver === undefined) throw new Error('the connection iso is not open');
  return driver;
}

/** A fresh table of two doctors on call in shift 1; the descriptor reads its columns after it exists. */
export async function seedDoctors(): Promise<void> {
  const schema = isoDriver().schema();
  await schema.dropTable(ISO_TABLE).ifExists();
  await schema.createTable(ISO_TABLE, (table) => {
    table.int('Id').primaryKey();
    table.int('Shift').notNull();
    table.int('OnCall').notNull();
    table.string('Name', 32).notNull();
  });
  await DI.get(Orm)?.reloadTableInfo();
  await IsoDoctor.insert([
    { Id: 1, Shift: 1, OnCall: 1, Name: 'old' },
    { Id: 2, Shift: 1, OnCall: 1, Name: 'old' },
  ]);
}

/** The SQLSTATE of a driver error, found through the `inner` / `cause` chain of the ORM's exceptions. */
export function sqlState(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; typeof current === 'object' && current !== null && depth < 6; depth++) {
    const code: unknown = Reflect.get(current, 'code');
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = Reflect.get(current, 'inner') ?? Reflect.get(current, 'cause');
  }
  return undefined;
}

/** Resolves for every party once all of them arrived. */
export function barrier(parties: number): () => Promise<void> {
  let left = parties;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    left -= 1;
    if (left === 0) open();
    return all;
  };
}
