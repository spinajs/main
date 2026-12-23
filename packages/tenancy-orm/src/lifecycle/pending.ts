import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { extractMigrationDescriptor } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { TenantUnavailable } from '@spinajs/tenancy';

import type { TenantModel } from '../models/TenantModel.js';
import { tenancySetting } from '../schema.js';

export const TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy-migrations.configuration.schema.json',
  $configurationModule: 'tenancy.migrations',
  description: 'Migrations of tenant schemas (tenancy.migrations.*)',
  type: 'object',
  properties: {
    onPending: { enum: ['serve', 'reject'], default: 'reject' },
    concurrency: { type: 'integer', minimum: 1, default: 4 },
  },
};

registerConfigurationSchemaAtImport(TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA);

/** Registers the tenancy.migrations schema again at boot: DI.clearCache() drops the registration made at import. */
@Injectable(Bootstrapper)
export class TenancyMigrationsConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA);
  }
}

export interface TenancyMigrationSettings {
  readonly onPending: 'serve' | 'reject';
  readonly concurrency: number;
}

/** `tenancy.migrations`, read when it is used. */
export function migrationSettings(): TenancyMigrationSettings {
  return tenancySetting<TenancyMigrationSettings>(['tenancy', 'migrations']);
}

/** The `PerPlacement` migrations of the connections in `bases` (configured names), by class name. */
export function placementMigrationNames(orm: Orm, bases: ReadonlySet<string>): string[] {
  return orm.Migrations.filter((m) => {
    const descriptor = extractMigrationDescriptor(m.type);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    return descriptor?.PerPlacement === true && driver !== undefined && bases.has(driver.Options.Name);
  })
    .map((m) => m.name)
    .sort();
}

/**
 * With `onPending: 'reject'` a tenant whose schema misses one of them is refused when its connection opens. What the
 * schema holds is what the lifecycle recorded when it migrated it.
 */
export async function assertPlacementCurrent(orm: Orm, bases: ReadonlySet<string>, row: TenantModel): Promise<void> {
  if (migrationSettings().onPending === 'serve') return;
  const expected = placementMigrationNames(orm, bases);
  if (expected.length === 0) return;
  const tenant = row.id;
  const migrated = new Set(row.lifecycleRecord().migrated ?? []);
  const missing = expected.filter((name) => !migrated.has(name));
  if (missing.length === 0) return;
  const listed = `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''}`;
  throw new TenantUnavailable('inactive', `tenancy-orm: tenant "${tenant}" misses ${missing.length} migration(s) of its schema (${listed}); run migrate-up --tenant ${tenant}, or set tenancy.migrations.onPending to 'serve'`);
}
