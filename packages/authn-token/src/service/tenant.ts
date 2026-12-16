import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';

// @spinajs/tenancy's TENANT_ID_PATTERN: the scope is read from the shared store by name, without a dependency on tenancy.
const TENANT_ID = /^[a-z0-9_-]{1,64}$/;

/** A value of the Tenant column: a tenant id, or '*' for a token created across all tenants. */
export function isTokenTenant(value: unknown): value is string {
  return value === '*' || (typeof value === 'string' && TENANT_ID.test(value));
}

/** The tenant scope `@spinajs/tenancy` keeps in the shared request store: the tenant id, '*' across all tenants. */
export function ambientTenant(): string | undefined {
  const scope: unknown = (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).getStore()?.Tenant;
  if (scope === null || typeof scope !== 'object') return undefined;
  const kind: unknown = Reflect.get(scope, 'kind');
  if (kind === 'all') return '*';
  const tenant: unknown = kind === 'tenant' ? Reflect.get(scope, 'tenant') : undefined;
  const id: unknown = tenant !== null && typeof tenant === 'object' ? Reflect.get(tenant, 'id') : undefined;
  return typeof id === 'string' && TENANT_ID.test(id) ? id : undefined;
}
