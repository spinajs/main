import { GuardConfinement } from '@spinajs/authz-orm';
import type { Confinement } from '@spinajs/authz-orm';
import { Injectable } from '@spinajs/di';
import type { SelectQueryBuilder } from '@spinajs/orm';
import { currentTenant } from '@spinajs/tenancy';

import { TenantModels } from '../tenant-models.js';

/** The predicate TenantScopeMiddleware ANDs to a select of a row-mode tenant model inside a tenant, unless `.acrossTenants()` lifted it. */
@Injectable(GuardConfinement)
export class TenantGuardConfinement extends GuardConfinement {
  public confinedTo(query: SelectQueryBuilder): Confinement | undefined {
    const tenant = currentTenant();
    const entry = query.Container.resolve(TenantModels).of(query.Model);
    if (tenant === undefined || entry === undefined || entry.isolation !== 'row' || entry.column === '') return undefined;
    // A blank reason is no mark, as in TenantScopeMiddleware.
    if (query.Context.tenancy?.across?.trim()) return undefined;
    return { column: entry.column, value: tenant.id };
  }
}
