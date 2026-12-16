import { DI, Injectable } from '@spinajs/di';
import type { ModelBaseClass } from '@spinajs/orm';
import { currentTenant, tenantScope } from '@spinajs/tenancy';
import { TenantModels } from '@spinajs/tenancy-orm';

import { PersonalDataScope } from '../scope.js';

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
}
