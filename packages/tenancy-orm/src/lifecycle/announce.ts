import { InvalidArgument } from '@spinajs/exceptions';
import { TenantSwitchDenied, loadTenantSettings, runInTenant, tenantChanged, tenantScope } from '@spinajs/tenancy';

/** Tells every listener of the tenant change bus that tenant `id` changed; with @spinajs/tenancy-cache that is every process. */
export async function announce(id: string): Promise<void> {
  await tenantChanged(id);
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
