import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Orm, OrmDriver, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { AbsoluteExpiration, DefaultSessionIssuer, SessionExpirationProvider, SessionProvider, SlidingCappedExpiration, SlidingExpiration } from '@spinajs/authn-session';
import _ from 'lodash';
import { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';

let sessionOverrides: Record<string, unknown> = {};
let connectionOverrides: Partial<IDriverOptions> = {};

export class DbSessionTestConfiguration extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return _.merge(
      {
        authn: {
          session: {
            service: 'DbSessionStore',
            expiration: { service: 'SlidingExpiration', ttl: 60 },
            db: { cleanupInterval: 1000 },
          },
        },
        db: {
          DefaultConnection: 'sqlite',
          Connections: [
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'session-provider-connection', ...connectionOverrides },
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' },
          ],
        },
        logger: {
          targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
          rules: [{ name: '*', level: 'trace', target: 'Empty' }],
        },
      },
      { authn: { session: sessionOverrides } },
    );
  }
}

/** Types these tests resolve; uncached between boots instead of a blanket DI.clearCache(). */
const OWNED_TYPES: unknown[] = [Configuration, DbSessionTestConfiguration, Orm, OrmMigrator, OrmMigrationGuard, SessionProvider, DbSessionStore, SessionExpirationProvider, AbsoluteExpiration, SlidingExpiration, SlidingCappedExpiration, DefaultSessionIssuer, SessionIssuer];

let registered = false;
let current: DbSessionStore | undefined;

async function shutdown(): Promise<void> {
  await current?.dispose();
  current = undefined;
  await DI.get(Orm)?.dispose();
  for (const t of OWNED_TYPES) {
    DI.uncache(t as never);
  }
}

async function configure(session: Record<string, unknown>, connection: Partial<IDriverOptions>): Promise<void> {
  await shutdown();
  if (!registered) {
    // The configuration loader reads every @spinajs package's config; without this it tries their CommonJS builds.
    DI.register(DbSessionTestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
      await b.bootstrap();
    }
    registered = true;
  }

  sessionOverrides = session;
  connectionOverrides = connection;
  await DI.resolve(Configuration);
}

/** The database (in memory unless `connection` names a file) with every migration applied, and the store over it. A replica starts without tables. */
export async function bootStore(session: Record<string, unknown> = {}, connection: Partial<IDriverOptions> = {}): Promise<DbSessionStore> {
  await configure(session, connection);
  await migrateTestDatabase();
  return (current = await DI.resolve(DbSessionStore));
}

/** Only the store, as an application that never resolves the Orm itself; the database is not migrated. */
export async function bootStoreAlone(connection: Partial<IDriverOptions>): Promise<DbSessionStore> {
  await configure({ db: { cleanupInterval: 3_600_000 } }, connection);
  return (current = await DI.resolve(DbSessionStore));
}

export const disposeStore = shutdown;

export async function sessionConnection(): Promise<OrmDriver> {
  return (await DI.resolve(Orm)).Connections.get('session-provider-connection')!;
}

export async function storedKeys(): Promise<string[]> {
  return (await DbSession.all()).map((r) => r.SessionId);
}
