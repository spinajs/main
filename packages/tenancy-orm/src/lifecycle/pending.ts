import { Configuration, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { extractMigrationDescriptor } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { TenantUnavailable } from '@spinajs/tenancy';

import { TENANT_MODEL } from '../models/TenantModel.js';

/** What the code uses where the configuration says nothing. */
export const TENANCY_MIGRATIONS_DEFAULTS = { onPending: 'reject', concurrency: 4 } as const;

export const TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy-migrations.configuration.schema.json',
  $configurationModule: 'tenancy.migrations',
  description: 'Migrations of tenant schemas (tenancy.migrations.*)',
  type: 'object',
  properties: {
    onPending: { enum: ['serve', 'reject'] },
    concurrency: { type: 'integer', minimum: 1 },
  },
};

registerConfigurationSchemaAtImport(TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA);

export interface TenancyMigrationSettings {
  readonly onPending: 'serve' | 'reject';
  readonly concurrency: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `tenancy.migrations`, read when it is used. */
export function migrationSettings(): TenancyMigrationSettings {
  const raw: unknown = DI.get(Configuration)?.get<unknown>(['tenancy', 'migrations']);
  const section = isRecord(raw) ? raw : {};
  const concurrency = section.concurrency;
  return {
    onPending: section.onPending === 'serve' ? 'serve' : TENANCY_MIGRATIONS_DEFAULTS.onPending,
    concurrency: typeof concurrency === 'number' && Number.isInteger(concurrency) && concurrency >= 1 ? concurrency : TENANCY_MIGRATIONS_DEFAULTS.concurrency,
  };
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
export async function assertPlacementCurrent(orm: Orm, bases: ReadonlySet<string>, tenant: string): Promise<void> {
  if (migrationSettings().onPending === 'serve') return;
  const expected = placementMigrationNames(orm, bases);
  if (expected.length === 0) return;
  const row = await DI.resolve(TENANT_MODEL).where('id', tenant).first();
  const migrated = new Set(row ? (row.lifecycleRecord().migrated ?? []) : []);
  const missing = expected.filter((name) => !migrated.has(name));
  if (missing.length === 0) return;
  const listed = `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''}`;
  throw new TenantUnavailable('inactive', `tenancy-orm: tenant "${tenant}" misses ${missing.length} migration(s) of its schema (${listed}); run migrate-up --tenant ${tenant}, or set tenancy.migrations.onPending to 'serve'`);
}
