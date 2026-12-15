import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzCommand, ResourceRef } from '@spinajs/authz';
import { OrmResourceAdapter, entryOf } from '@spinajs/authz-orm';
import { DI, Injectable } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { TenantDataPart, assertDeletingTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { pageTenantRows } from '../lifecycle/export.js';
import { TenantSystemScope } from '../lifecycle/system.js';
import { tenantDataPlan } from '../lifecycle/walker.js';
import { executeAll, maxBatch } from './admin-batch.js';
import { tenancyAuthz } from './host.js';
import { tenantResource } from './names.js';

const REASON = 'tenancy: the tenant was deleted';

/**
 * Every assignment, set and attribute authz holds at the tenant's resources and at `tenant:<id>` (`scope.forget`, one
 * command per node: `authz/src/admin/forget.ts:62-65`). Runs before the `rows:` steps, while the rows still name their keys.
 */
@Injectable(TenantDataPart)
export class TenantAuthzPart extends TenantDataPart {
  public readonly name = 'authz';

  public readonly order = 200;

  public readonly module = '@spinajs/tenancy-orm/authz';

  public async purge(context: TenantDataPartContext): Promise<void> {
    assertDeletingTenant(context, 'the authz grants');
    const authz = await tenancyAuthz();
    const forgetAll = (scopes: readonly ResourceRef[]): Promise<void> =>
      executeAll(authz, SYSTEM, scopes.map((scope): AuthzCommand => ({ kind: 'scope.forget', scope })), REASON);
    // The ref authz-orm keys the row's grants by; a key it cannot name throws rather than leave the grants behind.
    const adapter = DI.resolve(OrmResourceAdapter);
    const batch = await maxBatch();
    const models = tenantDataPlan(await DI.resolve(Orm)).models;
    let nodes: ResourceRef[] = [];
    // As SYSTEM: a read filter of authz must not hide a row whose node would then keep its grants.
    await runWithPrincipal(SYSTEM, async () => {
      for (const model of models) {
        if (model.isolation !== 'row' || entryOf(model.model) === undefined) continue;
        await pageTenantRows(model, async (rows) => {
          for (const row of rows) {
            nodes.push(adapter.refOf(row));
            if (nodes.length < batch) continue;
            await forgetAll(nodes);
            nodes = [];
          }
        });
      }
    });
    await forgetAll([...nodes, tenantResource(context.tenant.id)]);
  }
}

/** With authz installed, an export or a deletion reads and writes every row of the tenant as SYSTEM (TL-15). */
@Injectable(TenantSystemScope)
export class AuthzTenantSystemScope extends TenantSystemScope {
  public run<T>(fn: () => Promise<T>): Promise<T> {
    return runWithPrincipal(SYSTEM, fn);
  }
}
