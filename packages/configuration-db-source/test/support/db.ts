import { DI } from '@spinajs/di';
import '@spinajs/log';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { Orm, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { Configuration } from '@spinajs/configuration';
import { runWithPrincipal, SYSTEM } from '@spinajs/authz';

import { DbConfig, DbConfigSourceBotstrapper, DbConfigValueConverter, DbConfigWatcher } from '../../src/index.js';

type SetConfig = (path: readonly string[], value: unknown) => void;

export interface DbHandle {
  /** Inserts watched rows. */
  seed(rows: readonly { readonly path: string; readonly value: unknown }[]): Promise<void>;
  poll(): Promise<void>;
  value(path: string): unknown;
  dispose(): Promise<void>;
}

/** Query builders are thenables, hence PromiseLike. */
export const asSystem = <T>(fn: () => PromiseLike<T>): Promise<T> => runWithPrincipal(SYSTEM, async () => fn());

/** `migrateTestDatabase()`; the `orm.migrated` signal of its run is what sweeps the exposed options of a bootstrapped bootstrapper. */
export async function migrateAndSignal(): Promise<Orm> {
  const { orm } = await migrateTestDatabase();
  return orm;
}

/** An in-memory sqlite `configuration` table behind `DbConfig`, over the already installed test Configuration. */
export async function bootDb(setConfig: SetConfig, domain = 'root'): Promise<DbHandle> {
  setConfig(['logger'], { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] });
  setConfig(['db'], { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] });

  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  const orm = await migrateAndSignal();
  const config = (await DI.resolve(Configuration)) as Configuration;

  const bootstrapper = new DbConfigSourceBotstrapper();
  bootstrapper.authzDomain = domain;
  (bootstrapper as unknown as { Converter: DbConfigValueConverter }).Converter = await DI.resolve(DbConfigValueConverter);

  return {
    async seed(rows) {
      for (const r of rows) {
        await asSystem(() => DbConfig.insert({ Slug: r.path, Value: r.value, Group: 'test', Type: 'string', Watch: true, Exposed: true }));
      }
    },
    poll: () => bootstrapper.refreshWatched(),
    value: (path) => config.get(path),
    async dispose() {
      // a poll by hand resolves a root watcher while the Orm is cached; it must not carry over into the next file
      await DI.get(DbConfigWatcher)?.dispose();
      DI.uncache(DbConfigWatcher);
      orm.dispose();
      DI.uncache(OrmMigrator);
      DI.uncache(OrmMigrationGuard);
      DI.uncache(Orm);
      DI.uncache('orm-driver-sqlite');
      DI.unregister(SqliteOrmDriver);
    },
  };
}
