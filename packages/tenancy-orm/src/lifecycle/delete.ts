import { Configuration, isProduction, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { DeleteQueryBuilder, createQuery } from '@spinajs/orm';
import { Log } from '@spinajs/log-common';
import { currentTenant, isTenantId } from '@spinajs/tenancy';
import { DateTime } from 'luxon';

import { tenantRouter } from '../placements.js';
import { TenantModels } from '../tenant-models.js';
import { requireRow } from './record.js';
import type { TenantDataModel } from './walker.js';

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A deletion that stopped before `deleted`: going on would drop what is not the tenant's, leave something of it, or
 * verify before every writer ended. The tenant stays `deleting` and refused; a retry resumes at `step`.
 */
export class TenantDeletionStopped extends InvalidOperation {
  public readonly tenant: string;
  public readonly step: string;
  public readonly objects: readonly string[];

  public constructor(tenant: string, step: string, objects: readonly string[], why: string) {
    super(`tenancy-orm: the deletion of tenant "${tenant}" stopped at step ${step}: ${why}`);
    this.tenant = tenant;
    this.step = step;
    this.objects = objects;
  }
}

/** What the code uses where the configuration says nothing (`tenancy.lifecycle`). */
export const TENANCY_LIFECYCLE_DEFAULTS = { drainMs: 15 * 60_000 } as const;

export const TENANCY_LIFECYCLE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy-lifecycle.configuration.schema.json',
  $configurationModule: 'tenancy.lifecycle',
  description: 'Tenant lifecycle (tenancy.lifecycle.*)',
  type: 'object',
  properties: {
    drainMs: { type: 'integer', minimum: 0 },
  },
};

registerConfigurationSchemaAtImport(TENANCY_LIFECYCLE_CONFIGURATION_SCHEMA);

/** `tenancy.lifecycle.drainMs`: how long the longest unit of work of the application runs; read when a deletion needs it. */
export function lifecycleDrainMs(): number {
  const raw: unknown = DI.get(Configuration)?.get<unknown>(['tenancy', 'lifecycle', 'drainMs']);
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : TENANCY_LIFECYCLE_DEFAULTS.drainMs;
}

/** What a production process logs at its start when the drain is off; undefined otherwise. */
export function drainOffWarning(drainMs: number, production: boolean): string | undefined {
  if (drainMs !== 0 || !production) return undefined;
  return 'tenancy.lifecycle.drainMs is 0: a deletion reports deleted without waiting for the requests, jobs and commands admitted before the suspension, which can still write rows of the tenant after it; 0 is meant for tests, set it to the longest time a unit of work of the application runs';
}

@Injectable(Bootstrapper)
export class TenancyLifecycleBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    // The configuration is loaded when the Orm resolves, and a process that never resolves it deletes no tenant.
    DI.once('di.resolved.Orm', () => {
      const warning = drainOffWarning(lifecycleDrainMs(), isProduction(DI.get(Configuration) ?? undefined));
      if (warning !== undefined) DI.resolve(Log, ['tenancy-orm']).warn(warning);
    });
  }
}

/** Runs `fn` with every lookup on its base connection: a deleting tenant's own connection is gone or about to be. */
export function onSharedConnection<T>(fn: () => Promise<T>): Promise<T> {
  const router = tenantRouter();
  return router === undefined ? fn() : router.onBase(fn);
}

/**
 * Deletes the rows of `model` that belong to `tenant`, inside that tenant's scope. A DELETE built here removes the
 * rows of a `@SoftDelete` model too, which `destroy()` would only mark.
 *
 * The statement names the tenant itself: `TenantScopeMiddleware` adds no condition for a builder whose model it does
 * not recognise, nor in the all-tenants scope, and `DELETE ... WHERE true` would then remove every tenant's rows.
 */
export async function deleteTenantRows(model: TenantDataModel, tenant: string): Promise<number> {
  const entry = DI.resolve(TenantModels).of(model.model);
  if (!isTenantId(tenant) || currentTenant()?.id !== tenant || entry === undefined || entry.isolation !== 'row' || entry.column === '') {
    throw new InvalidOperation(`tenancy-orm: the rows of ${model.name} are not deleted: the statement cannot be confined to tenant ${JSON.stringify(tenant)}`);
  }
  const { query } = createQuery(model.model, DeleteQueryBuilder);
  query.where(entry.column, tenant);
  const result: unknown = await query;
  return isRecord(result) && typeof result.RowsAffected === 'number' ? result.RowsAffected : 0;
}

/** A deleted tenant keeps its id, slug and name; its domains are free again and its settings are gone. */
export async function scrubDeletedTenant(id: string): Promise<void> {
  const row = await requireRow(id);
  row.domains = [];
  row.settings = {};
  row.updated_at = DateTime.utc();
  await row.update();
}
