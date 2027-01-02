import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode, Orm, OrmDriver, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { IdentityStore, RoleSource } from '@spinajs/authn/contracts';

import { TokenOwnerResolver, UsersTableTokenOwnerResolver } from '../../src/service/owner-resolver.js';
import { dir, dropOwnCompiledDirs, registerAuthnSchema } from '../db-common.js';

export { insertUserRow } from './app.js';

const CONNECTION = 'default';

/**
 * In-memory sqlite with this package's migrations, for the 3.0 suites. No
 * `users` table exists until {@link insertUserRow} creates it.
 */
class V3DbConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    dropOwnCompiledDirs(this);
  }

  protected onLoad(): unknown {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      system: {
        dirs: {
          migrations: [dir('./../src/migrations')],
        },
      },
      db: {
        DefaultConnection: CONNECTION,
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: CONNECTION,
            Migration: {
              Table: 'orm_migrations',
              Transaction: { Mode: MigrationTransactionMode.PerMigration },
            },
          },
        ],
      },
    };
  }
}

function uncacheOwn(): void {
  DI.uncache(OrmMigrator);
  DI.uncache(OrmMigrationGuard);
  DI.uncache(Orm);
  DI.uncache(Configuration);
  DI.uncache(V3DbConfiguration);
  DI.uncache('orm-driver-sqlite');
  DI.uncache(SqliteOrmDriver);
  DI.uncache(UsersTableTokenOwnerResolver);
  DI.uncache(TokenOwnerResolver);
}

// An earlier suite may leave a RoleSource or IdentityStore registered; the 3.0 suites register their own or assert
// there is none.
const FOREIGN_PORTS = [RoleSource, IdentityStore] as Class<unknown>[];
let restoreForeign: (() => void) | undefined;

function hideForeignRegistrations(): void {
  if (restoreForeign) {
    return;
  }
  const hidden = FOREIGN_PORTS.map((port) => ({ port, types: DI.getRegisteredTypes(port) ?? [] })).filter((h) => h.types.length > 0);
  for (const { port, types } of hidden) {
    types.forEach((type) => DI.unregister(type));
    DI.uncache(port);
  }
  restoreForeign = () => {
    for (const { port, types } of hidden) {
      types.forEach((type) => DI.register(type).as(port));
      DI.uncache(port);
    }
    restoreForeign = undefined;
  };
}

/**
 * Boots a fresh database; anything a previous suite left cached under these
 * types is dropped first.
 */
export async function bootV3Db(): Promise<OrmDriver> {
  uncacheOwn();
  hideForeignRegistrations();

  DI.register(V3DbConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  registerAuthnSchema();

  await DI.resolve(Configuration);
  await migrateTestDatabase();

  return v3Connection();
}

export async function shutdownV3Db(): Promise<void> {
  await DI.get(Orm)?.dispose();
  uncacheOwn();
  DI.unregister(V3DbConfiguration);
  restoreForeign?.();
}

export function v3Connection(): OrmDriver {
  const connection = DI.get(Orm)?.Connections.get(CONNECTION);
  if (!connection) {
    throw new Error('bootV3Db() has not run');
  }

  return connection;
}
