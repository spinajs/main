import { DI, Injectable } from '@spinajs/di';
import type { ModelBaseClass } from '@spinajs/orm';
import { TenancyServices, TenantIterationAborted, currentTenant, forEachTenant, runInTenant, tenantScope } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';
import { TenantModels } from '@spinajs/tenancy-orm';

import type { TenantNotVisited } from '../listener.js';
import { PersonalDataScope } from '../scope.js';
import type { TenantFailure, TenantVisit } from '../scope.js';

/** A suspended tenant still holds rows and opens a connection; a deleting or deleted one opens none. */
const VISITED: TenantState[] = ['active', 'suspended'];
/** Listed in the report; deleted tenants are not: their schema is gone. */
const NOT_VISITED: TenantState[] = ['provisioning', 'deleting'];

/** The tenant models of tenancy-orm and the tenant scope of `@spinajs/tenancy`. */
@Injectable(PersonalDataScope)
export class TenantPersonalDataScope extends PersonalDataScope {
  /** `has()`, not `of()`: it never throws for a tenant model whose options cannot be served. */
  public isTenantModel(model: ModelBaseClass): boolean {
    return DI.resolve(TenantModels).has(model);
  }

  public currentTenant(): string | undefined {
    return currentTenant()?.id;
  }

  public acrossTenants(): boolean {
    return tenantScope()?.kind === 'all';
  }

  public placed(model: ModelBaseClass): boolean {
    return DI.resolve(TenantModels).isolationOf(model) === 'schema';
  }

  /** forEachTenant's registry; listed first, so a registry that fails here fails before any tenant is written. */
  public async eachTenant(fn: (tenant: string) => Promise<void>): Promise<TenantVisit> {
    const notVisited: TenantNotVisited[] = [];
    for await (const t of (await DI.RootContainer.resolve(TenancyServices)).registry.list({ states: NOT_VISITED })) {
      if (NOT_VISITED.includes(t.state)) notVisited.push({ tenant: t.id, state: t.state });
    }
    let failed: TenantFailure[];
    try {
      failed = [...(await forEachTenant((t) => fn(t.id), { states: VISITED })).failed];
    } catch (err) {
      if (!(err instanceof TenantIterationAborted)) throw err;
      failed = [...err.report.failed, { tenant: '(registry)', error: err.cause }];
    }
    return { failed, notVisited };
  }

  public inTenant<T>(tenant: string, fn: () => Promise<T>): Promise<T> {
    return runInTenant(tenant, fn);
  }
}
