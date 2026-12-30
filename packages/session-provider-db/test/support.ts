import { inspect } from 'node:util';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import type { LogLevel, MemoryTarget } from '@spinajs/log';
import { Orm, QueryContext } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import type { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';

/** `session` replaces keys of `authn.session`. Without a `db` of its own the sweep timer never ticks in a test. */
export function configOf(session: Record<string, unknown> = {}, connection: Partial<IDriverOptions> = {}): Record<string, unknown> {
  return {
    authn: {
      session: {
        service: 'DbSessionStore',
        expiration: { service: 'SlidingExpiration', ttl: 60 },
        db: { cleanupInterval: 3_600_000 },
        ...session,
      },
    },
    db: {
      DefaultConnection: 'session-provider-connection',
      Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'session-provider-connection', ...connection }],
    },
    logger: {
      targets: [
        { name: 'Empty', type: 'BlackHoleTarget' },
        { name: 'Memory', type: 'MemoryTarget' },
      ],
      rules: [
        { name: '*', level: 'trace', target: 'Empty' },
        { name: 'db-session-store', level: 'trace', target: 'Memory' },
        { name: 'session-store', level: 'trace', target: 'Memory' },
      ],
    },
  };
}

let app: TestApp | undefined;

export async function disposeStore(): Promise<void> {
  await app?.dispose();
  app = undefined;
}

async function boot(session: Record<string, unknown>, connection: Partial<IDriverOptions>): Promise<TestApp> {
  await disposeStore();
  return (app = await createTestApp({ config: configOf(session, connection) }));
}

/** The database (in memory unless `connection` names a file) with every migration applied, and the store over it. A replica starts without tables. */
export async function bootStore(session: Record<string, unknown> = {}, connection: Partial<IDriverOptions> = {}): Promise<DbSessionStore> {
  const { container } = await boot(session, connection);
  await migrateTestDatabase(container);
  return container.resolve(DbSessionStore);
}

/** Only the store, as an application that never resolves the Orm itself; the database is not migrated. */
export async function bootStoreAlone(connection: Partial<IDriverOptions>): Promise<DbSessionStore> {
  return (await boot({}, connection)).resolve(DbSessionStore);
}

export async function sessionConnection(): Promise<OrmDriver> {
  return (await DI.resolve(Orm)).Connections.get('session-provider-connection')!;
}

export async function storedKeys(): Promise<string[]> {
  return (await DbSession.all()).map((r) => r.SessionId);
}

/** The result of `run` and every entry the store logged meanwhile: its level, and all it holds as text, fields included. */
export async function logged<T>(run: () => Promise<T>): Promise<[T, { level: LogLevel; text: string }[]]> {
  const memory = DI.resolve<MemoryTarget>('MemoryTarget');
  memory.clear();
  return [await run(), memory.getRecords().map((entry) => ({ level: entry.Level, text: inspect(entry, { depth: null }) }))];
}

export type Step = [after: QueryContext, change: () => Promise<unknown>];

/** Runs each change once, in order, right after the next statement of its kind; `reads` counts the selects of the code under test. */
export async function interleave(...steps: Step[]): Promise<{ reads: number; left: Step[] }> {
  const db = (await sessionConnection()) as SqliteOrmDriver;
  const execute = db.executeOnDb.bind(db);
  const state = { reads: 0, left: steps };
  let changing = false;
  sinon.stub(db, 'executeOnDb').callsFake(async (stmt, params, context) => {
    const result: unknown = await execute(stmt, params, context);
    if (changing) {
      return result;
    }
    state.reads += context === QueryContext.Select ? 1 : 0;
    if (state.left[0]?.[0] === context) {
      changing = true;
      await state.left.shift()![1]();
      changing = false;
    }
    return result;
  });
  return state;
}
