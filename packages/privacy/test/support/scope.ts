import { DI } from '@spinajs/di';
import { currentTenant, tenantScope } from '@spinajs/tenancy';

import { PersonalDataScope } from '../../src/index.js';

/**
 * Registered by every boot: tenancy-orm is a dev dependency, so NoPersonalDataScope would refuse (behaviour 1f). Tenant
 * models are the classes `@Tenant()` declared, read as tenancy-orm records them.
 */
export class TestPersonalDataScope extends PersonalDataScope {
  public isTenantModel(model: unknown): boolean {
    return (DI.getRegisteredTypes('__tenant_models__') ?? []).some((c) => c === model);
  }

  public currentTenant(): string | undefined {
    return currentTenant()?.id;
  }

  public acrossTenants(): boolean {
    return tenantScope()?.kind === 'all';
  }
}
