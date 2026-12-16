import { AuthzContributor, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzCommand, AuthzContribution, ResourceRef } from '@spinajs/authz';
import { OrmResourceAdapter, entryOf, forgetsInDeleteTransaction } from '@spinajs/authz-orm';
import { DI, Injectable, Singleton } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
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

const DELETION_BACKEND_WARNING =
  "authz.admin.backend is not DbAuthzAdminBackend: a row that work admitted before a tenant's suspension writes after the deletion's part:authz step, and that its rows: step deletes, keeps its grants until authz-orm's delete observer forgets them after the commit, best effort (a failure is only logged); another tenant's row that takes the same key later would inherit them. Set authz.admin.backend to DbAuthzAdminBackend where tenants are deleted";

/** TL-DRAIN-WINDOW: only DbAuthzAdminBackend forgets a deleted row's grants in the delete's own transaction. */
@Singleton()
@Injectable(AuthzContributor)
export class TenantDeletionBackendCheck extends AuthzContributor {
  public contribute(_domain: string): AuthzContribution {
    if (!forgetsInDeleteTransaction()) DI.resolve(Log, ['tenancy-orm']).warnOnce('tenant-deletion-backend', DELETION_BACKEND_WARNING);
    return {};
  }
}
