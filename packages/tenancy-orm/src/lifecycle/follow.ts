import { Container, DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { Orm } from '@spinajs/orm';
import { TenantChangeBus } from '@spinajs/tenancy';
import type { TenantChange, TenantState } from '@spinajs/tenancy';

import { TENANT_MODEL } from '../models/TenantModel.js';
import { tenantRouter } from '../placements.js';

// Not every state but 'active': seeders and exports of a provisioning or suspended tenant hold its connection, and
// admission already refuses that tenant's requests.
const CLOSING_STATES: ReadonlySet<TenantState> = new Set(['deleting', 'deleted']);

/** The tenant connections of `tenant` (of every tenant without one) whose tenant is gone, being deleted or has another schema. */
export async function staleConnections(orm: Orm, tenant: string | undefined): Promise<string[]> {
  const router = tenantRouter();
  if (router === undefined) return [];
  const stale: string[] = [];
  for (const driver of [...orm.Connections.values()]) {
    const placement = router.placementOf(driver);
    if (placement === undefined || (tenant !== undefined && placement.tenant !== tenant)) continue;
    const row = await router.onBase(async () => await DI.resolve(TENANT_MODEL).where('id', placement.tenant).first());
    if (!row || CLOSING_STATES.has(row.state) || row.placement?.schema !== placement.schema) stale.push(driver.Options.Name);
  }
  return stale;
}

/** Every process drops the connections of a tenant that is being deleted, was deleted or moved to another schema. */
export async function followTenantChanges(container: Container, orm: Orm): Promise<() => void> {
  const bus = await container.resolve(TenantChangeBus);
  return bus.subscribe((change: TenantChange) => {
    // Not thrown: the bus delivers to every listener. A connection left open is refused at its next open, not before.
    staleConnections(orm, change.tenant)
      .then((names) => Promise.all(names.map((name) => orm.removeConnection(name))))
      .catch((error: unknown) => {
        DI.resolve(Log, ['tenancy-orm']).warn({ tenant: change.tenant, error }, 'Tenant ${tenant} changed, but its open connections could not be checked or closed; they serve the old placement until they are reopened');
      });
  });
}

// For the life of the process, like the column warm-up of the placements.
DI.on('di.resolved.Orm', (container: unknown, orm: unknown) => {
  if (container instanceof Container && orm instanceof Orm) {
    followTenantChanges(container, orm).catch((error: unknown) => {
      DI.resolve(Log, ['tenancy-orm']).warn({ error }, 'The tenant change bus could not be followed; open tenant connections are not closed when a tenant is deleted or moved');
    });
  }
});
