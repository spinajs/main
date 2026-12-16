import { DI } from '@spinajs/di';
import type { Orm } from '@spinajs/orm';
import { TenantUnavailable } from '@spinajs/tenancy';

import { TENANT_MODEL } from '../models/TenantModel.js';
import { sharedCopiesIn } from './schema-checks.js';
import { TenantProvisioner } from './provisioner.js';
import type { TenantSchemaMark } from './provisioner.js';

const described = (mark: TenantSchemaMark | null | undefined): string =>
  mark === undefined ? 'it does not exist' : mark === null ? 'it carries no tenant mark' : `it carries the mark of ${mark.deleted ? 'a deleted tenant' : `a row of tenant "${mark.tenant}"`}`;

/**
 * Before a tenant connection opens (once per open, not per statement): the tenant is not on its way out, and on every
 * base in `bases` the schema is this row's (`spinajs:tenant:<id>:<token>`) and holds no copy of a shared table.
 */
export async function assertTenantSchemaOpen(orm: Orm, bases: ReadonlySet<string>, tenant: string, schema: string): Promise<void> {
  const row = await DI.resolve(TENANT_MODEL).where('id', tenant).first();
  if (!row || row.state === 'deleting' || row.state === 'deleted') {
    throw new TenantUnavailable('inactive', `tenancy-orm: tenant "${tenant}" is ${row?.state ?? 'unknown'}; no connection of its schema is opened`);
  }
  const token = row.lifecycleRecord().schemaToken;
  const provisioner = await DI.resolve(TenantProvisioner);
  for (const name of bases) {
    const base = orm.Connections.get(name);
    if (base === undefined) continue;
    const mark = await provisioner.owner(base, schema);
    if (!mark || mark.deleted || mark.tenant !== tenant || token === undefined || mark.token !== token) {
      throw new TenantUnavailable('inactive', `tenancy-orm: the schema "${schema}" is not marked for this row of tenant "${tenant}" on connection ${name} (${described(mark)}); run tenant:migrate ${tenant} to see how to mark a schema made by hand`);
    }
    const copies = await sharedCopiesIn(orm, base, schema);
    if (copies.length > 0) {
      throw new TenantUnavailable('inactive', `tenancy-orm: the schema "${schema}" of tenant "${tenant}" holds ${copies.join(', ')}, a table of the shared schema of connection ${name}; drop it there`);
    }
  }
}
