import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { tenantRegistry } from '@spinajs/tenancy';

import { TenantConnectionRouter } from './placements.js';

export { placedModels } from './placed-read.js';

function routerOf(orm: Orm): TenantConnectionRouter | undefined {
  return orm.Router instanceof TenantConnectionRouter ? orm.Router : undefined;
}

/** Reads the columns of the schema-mode models again, from `schema`: call it after the tenant schemas were migrated. */
export async function refreshPlacedColumns(schema: string): Promise<void> {
  const orm = await DI.resolve(Orm);
  const router = routerOf(orm);
  if (!router) throw new InvalidOperation('tenancy-orm: schema-mode models need TenantConnectionRouter as the connection router of the Orm');
  await router.readColumns(orm, schema, true);
}

/** Reads them from the first active tenant that has a placement; nothing when there is no such tenant yet. */
export async function warmPlacedColumns(orm: Orm): Promise<void> {
  const router = routerOf(orm);
  if (!router || router.placedBases(orm).size === 0 || router.columnsKnown(orm)) return;

  const schema = await router.onBase(async () => {
    for await (const tenant of (await tenantRegistry()).list({ states: ['active'] })) {
      if (tenant.placement !== undefined) return tenant.placement.schema;
    }
    return undefined;
  });
  if (schema !== undefined) await router.readColumns(orm, schema);
}

// Kept for the life of the process, like the scope guard. Not awaited by the boot: a statement that comes first waits
// for the read in the middleware; a boot with no tenant table yet (a migration tool) fails here and is tried again there.
DI.on('di.resolved.Orm', (_container: unknown, orm: unknown) => {
  if (orm instanceof Orm) warmPlacedColumns(orm).catch(() => undefined);
});
