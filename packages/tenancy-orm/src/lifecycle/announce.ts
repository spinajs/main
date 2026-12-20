import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { TenantSwitchDenied, loadTenantSettings, runInTenant, tenantChanged, tenantScope } from '@spinajs/tenancy';

import { tenancyDriver } from './record.js';

/**
 * Tells every listener of the tenant change bus that tenant `id` changed (every process, with a bus that reaches other
 * processes), then runs `then`. Inside a transaction of the tenancy connection both wait for its commit, and a rollback
 * drops them: announced earlier, a lookup before the commit would cache the old row again for tenancy.registryCacheMs.
 * The write is committed when they run, so a failure is logged, not thrown.
 */
export async function announce(id: string, then?: () => Promise<void>): Promise<void> {
  await (await tenancyDriver()).Transactions.afterCommit(async () => {
    try {
      await tenantChanged(id);
      await then?.();
    } catch (error) {
      DI.resolve(Log, ['tenancy-orm']).error({ tenant: id, error }, 'Tenant ${tenant} was changed, but announcing it failed; other processes see the change after tenancy.registryCacheMs');
    }
  });
}

/**
 * Enters tenant `id` for a lifecycle step; no entry point admitted it (it is not active), so its settings are loaded
 * here. The operation checks the tenant's state before it calls this; a tenant whose settings cannot be read is not entered.
 */
export async function inTenant<T>(id: string, fn: () => Promise<T>): Promise<T> {
  await loadTenantSettings(id);
  return runInTenant(id, fn);
}

/** A lifecycle operation names its tenant and enters it itself. */
export function refuseTenantScope(operation: string): void {
  const scope = tenantScope();
  if (scope?.kind === 'tenant') {
    throw new TenantSwitchDenied(`tenancy-orm: ${operation} acts on the tenant it names and runs outside a tenant scope; it runs inside tenant "${scope.tenant.id}"`);
  }
}

export function reasonOf(reason: unknown, operation: string): string {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text === '') throw new InvalidArgument(`tenancy-orm: ${operation} needs a reason`, 'reason');
  return text;
}

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
