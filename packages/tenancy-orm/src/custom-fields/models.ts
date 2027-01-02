import { CustomFieldModels } from '@spinajs/custom-fields';
import type { CustomFieldsDeclaration, CustomFieldsScope, CustomFieldsSpec } from '@spinajs/custom-fields';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { IModelStatic } from '@spinajs/orm';
import { currentTenant } from '@spinajs/tenancy';

import { TENANT_TYPE } from '../authz/names.js';
import { TenantModels, nameOf } from '../tenant-models.js';

/**
 * Refuses a marked model whose metadata the tenants share: a field that one tenant renames or removes would take the
 * values of the others with it. Not checked when the Orm resolves: the first `migrate-up` has no tables to read.
 */
@Singleton()
@Injectable(CustomFieldModels)
export class TenantCustomFieldModels extends CustomFieldModels {
  @Autoinject(TenantModels)
  protected Tenants: TenantModels;

  public override definitionsScope(): CustomFieldsScope | undefined {
    const tenant = currentTenant();
    return tenant && { type: TENANT_TYPE, id: tenant.id };
  }

  protected override specOf(model: IModelStatic, declared: CustomFieldsDeclaration): CustomFieldsSpec {
    const spec = super.specOf(model, declared);
    if (!this.Tenants.has(spec.metadata)) {
      const metadata = nameOf(spec.metadata);
      throw new InvalidOperation(
        `custom fields of ${model.name}: its metadata model ${metadata} is not a tenant model, so a field that one tenant renames or removes would change the values of every tenant; declare ${metadata} with @Tenant() or registerTenantModel()`,
      );
    }
    return spec;
  }
}
