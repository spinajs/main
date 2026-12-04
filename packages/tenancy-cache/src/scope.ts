import { Injectable, Singleton } from '@spinajs/di';
import { CacheScope } from '@spinajs/cache';
import { tenantScope } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

/** Keys every cache entry by the tenant of the current scope; across all tenants nothing is cached. */
@Singleton()
@Injectable(CacheScope)
export class TenantCacheScope extends CacheScope {
  public segments(): readonly string[] | null {
    let scope: TenantScope | undefined;
    try {
      scope = tenantScope();
    } catch {
      // A store that cannot be read may hold any tenant's scope.
      return null;
    }
    if (scope === undefined) return [];
    return scope.kind === 'tenant' ? [`tenant:${scope.tenant.id}`] : null;
  }
}
