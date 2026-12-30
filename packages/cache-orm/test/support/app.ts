import '@spinajs/log';
import '@spinajs/orm-sqlite';
import sinon from 'sinon';
import { CacheService } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import type { Constructor, IContainer } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
// registers the query extension and the result cache before the Orm resolves
import { CacheTagLog, DbMessageTransport, DbTagBus } from '../../src/index.js';
import './migrations.js';
import { Customer, Invoice } from './models.js';

/** One that hears of a write after its commit, and one that carries the message in the transaction. */
export const TRANSPORTS = ['InProcessTransport', 'DbMessageTransport'] as const;

export const SILENT_LOGGER = {
  targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
  rules: [{ name: '*', level: 'error', target: 'Empty' }],
};

export const sqlite = (name: string, filename = ':memory:'): Record<string, unknown> => ({
  Driver: 'orm-driver-sqlite',
  Filename: filename,
  Name: name,
  Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
});

export const SQLITE_DB: Record<string, unknown> = { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('reports')] };

export interface CacheAppOptions {
  readonly db?: Record<string, unknown>;
  readonly cache?: Record<string, unknown>;
  /** `messageBus.transport`. */
  readonly transport?: string;
  readonly register?: (container: IContainer) => unknown;
  /** 'child': an application in a container with its own singletons, its Orm and its cache among them. */
  readonly scope?: 'child';
}

export async function bootCacheApp(options: CacheAppOptions = {}): Promise<TestApp> {
  const own = options.cache ?? {};
  const orm: unknown = own.orm;
  const app = await createTestApp({
    config: {
      logger: SILENT_LOGGER,
      db: withReports(options.db ?? SQLITE_DB),
      // The tail's own selects pass the result cache port and the statement spy; a test that wants polls asks for them.
      cache: { ttlJitter: 0, ...(options.transport === 'InProcessTransport' ? { bus: 'InProcessTagBus' } : {}), ...own, orm: { tagLog: { pollMs: 3_600_000 }, ...(typeof orm === 'object' && orm !== null ? orm : {}) } },
      ...(options.transport === undefined ? {} : { messageBus: { transport: options.transport } }),
    },
    register: options.register,
    scope: options.scope,
  });
  // An application boot only checks migrations; this applies them and resolves the Orm, which takes the result cache at the end of its boot.
  try {
    await migrateTestDatabase(app.container);
  } catch (error) {
    await app.dispose();
    throw error;
  }
  return app;
}

/** The tags of every message this process hears from now on, one list per message. */
export async function heard(app: TestApp): Promise<string[][]> {
  const seen: string[][] = [];
  (await app.resolve(CacheService)).bus.subscribe((bumps) => seen.push(bumps.map((bump) => bump.tag)));
  (await app.resolve(MessageBus)).subscribe(({ tags }) => seen.push([...tags]), () => undefined);
  return seen;
}

export function mainDriver(): SqliteOrmDriver {
  const driver = DI.get(Orm)?.Connections.get('main');
  if (!(driver instanceof SqliteOrmDriver)) throw new Error('the main connection is not an open sqlite driver');
  return driver;
}

export interface StatementSpy {
  all(): string[];
  /** The selects sent, those containing `fragment` when it is given. */
  selects(fragment?: string): string[];
  restore(): void;
}

/** Records the SQL the main connection sends from now on. */
export function statements(): StatementSpy {
  const spy = sinon.spy(mainDriver(), 'executeOnDb');
  const all = (): string[] => spy.getCalls().map((call) => String(call.args[0]));
  return {
    all,
    selects: (fragment) => all().filter((sql) => /^\s*select/i.test(sql) && (fragment === undefined || sql.includes(fragment))),
    restore: () => spy.restore(),
  };
}

export async function seed(): Promise<void> {
  await Customer.insert([
    { Id: 1, Name: 'ann' },
    { Id: 2, Name: 'bob' },
  ]);
  await Invoice.insert([
    { Id: 1, customer_id: 1, Status: 'open', Total: 10 },
    { Id: 2, customer_id: 1, Status: 'open', Total: 20 },
    { Id: 3, customer_id: 2, Status: 'open', Total: 30 },
  ]);
}

/** Every app of this suite has `reports`: the migrations registered at import name it. */
function withReports(db: Record<string, unknown>): Record<string, unknown> {
  const connections: unknown = db.Connections;
  const list: unknown[] = Array.isArray(connections) ? connections : [];
  const named = list.some((connection) => typeof connection === 'object' && connection !== null && Reflect.get(connection, 'Name') === 'reports');
  return named ? db : { ...db, Connections: [...list, sqlite('reports')] };
}

export function driverNamed(name: string): OrmDriver {
  const driver = DI.get(Orm)?.Connections.get(name);
  if (driver === undefined) throw new Error(`connection ${name} is not open`);
  return driver;
}

function processWith(type: Constructor<object>): IContainer {
  const container = DI.child();
  container.register(CacheTagLog).asSelf();
  container.register(type).asSelf();
  return container;
}

/** The bus of another process on the same databases: its own origin, cursors and knowledge of the log. */
export const otherProcess = (): DbTagBus => processWith(DbTagBus).resolve(DbTagBus);

/** The transport of another process on the same databases, with cursors of its own. */
export const otherTransport = (): Promise<DbMessageTransport> => processWith(DbMessageTransport).resolve(DbMessageTransport);

/** A second connection to the database of `main`, as tenancy-orm adds one per tenant: it opens on its first statement. */
export function addRuntimeConnection(name: string): OrmDriver {
  DI.get(Orm)?.addConnection(name, { ...driverNamed('main').Options, Migration: undefined });
  return driverNamed(name);
}
