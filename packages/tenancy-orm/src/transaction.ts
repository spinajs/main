import { DI } from '@spinajs/di';
import { extractModelDescriptor } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import { TenantSwitchDenied } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import { tenantRouter } from './placements.js';
import { TenantModels } from './tenant-models.js';

// The scope the first statement of each open transaction ran in.
const pinned = new WeakMap<object, string>();

export function scopeKey(scope: TenantScope | undefined): string {
  if (scope === undefined) return 'none';
  return scope.kind === 'all' ? 'all' : `tenant:${scope.tenant.id}`;
}

export function scopeChanged(from: string, to: string, driver: OrmDriver): TenantSwitchDenied {
  return new TenantSwitchDenied(`tenancy-orm: the tenant scope changed from ${from} to ${to} inside an open transaction on connection ${driver.Options.Name}; a connection that carries tenant session settings keeps one scope per transaction`);
}

export function placementScopeChanged(from: string, to: string, driver: OrmDriver): TenantSwitchDenied {
  return new TenantSwitchDenied(`tenancy-orm: the tenant scope changed from ${from} to ${to} inside an open transaction on the tenant connection ${driver.Options.Name}; a transaction on a tenant's connection stays in that tenant`);
}

/** Whether `driver` is the connection of one tenant's schema. */
export function isTenantConnection(driver: OrmDriver): boolean {
  return tenantRouter()?.placementOf(driver) !== undefined;
}

/**
 * Whether statements on `driver` run under tenant session settings: a tenant model on it declares row level security.
 * A tenant's connection answers for the base connection it derives from, which is the one the models are bound to.
 */
export function carriesTenantSettings(driver: OrmDriver): boolean {
  const base = tenantRouter()?.baseOf(driver) ?? driver;
  return DI.resolve(TenantModels).rlsModels().some((model) => extractModelDescriptor(model)?.Driver === base);
}

/**
 * T4: the session settings of a transaction are applied once, at BEGIN, so every statement of it runs in the scope of
 * the first, a statement on a shared table too: it can join a tenant table.
 */
export function keepOneScopePerTransaction(query: QueryBuilder, scope: TenantScope | undefined): void {
  const driver = query.Driver;
  const transaction = driver.Transactions.Current;
  if (transaction === undefined || !carriesTenantSettings(driver)) return;
  const key = scopeKey(scope);
  const first = pinned.get(transaction);
  if (first === undefined) pinned.set(transaction, key);
  else if (first !== key) throw scopeChanged(first, key, driver);
}
