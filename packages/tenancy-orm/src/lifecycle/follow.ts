import { Container, DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { TenantChangeBus } from '@spinajs/tenancy';
import type { TenantChange } from '@spinajs/tenancy';

import { TenantModel } from '../models/TenantModel.js';
import { tenantRouter } from '../placements.js';

/** The tenant connections of `tenant` (of every tenant without one) whose tenant is not active any more or has another schema. */
export async function staleConnections(orm: Orm, tenant: string | undefined): Promise<string[]> {
  const router = tenantRouter();
  if (router === undefined) return [];
  const stale: string[] = [];
  for (const driver of [...orm.Connections.values()]) {
    const placement = router.placementOf(driver);
    if (placement === undefined || (tenant !== undefined && placement.tenant !== tenant)) continue;
    const row = await router.onBase(async () => await TenantModel.where('id', placement.tenant).first());
    if (!row || row.state !== 'active' || row.placement?.schema !== placement.schema) stale.push(driver.Options.Name);
  }
  return stale;
}

/** Every process drops the connections of a tenant that was suspended, deleted or moved to another schema. */
export async function followTenantChanges(container: Container, orm: Orm): Promise<() => void> {
  const bus = await container.resolve(TenantChangeBus);
  return bus.subscribe((change: TenantChange) => {
    // Admission already refuses such a tenant; a removal that fails here only keeps its pool open longer.
    staleConnections(orm, change.tenant)
      .then((names) => Promise.all(names.map((name) => orm.removeConnection(name))))
      .catch(() => undefined);
  });
}

// For the life of the process, like the column warm-up of the placements.
DI.on('di.resolved.Orm', (container: unknown, orm: unknown) => {
  if (container instanceof Container && orm instanceof Orm) followTenantChanges(container, orm).catch(() => undefined);
});
