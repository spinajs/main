import { DI } from '@spinajs/di';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { TenantUnavailable } from '@spinajs/tenancy';

import type { TenantModel } from '../models/TenantModel.js';
import { sharedCopiesIn } from './schema-checks.js';
import { TenantProvisioner } from './provisioner.js';
import type { TenantSchemaMark } from './provisioner.js';

const described = (mark: TenantSchemaMark | null | undefined): string =>
  mark === undefined ? 'it does not exist' : mark === null ? 'it carries no tenant mark' : `it carries the mark of ${mark.deleted ? 'a deleted tenant' : `a row of tenant "${mark.tenant}"`}`;

/**
 * Before a tenant connection opens (once per open, not per statement): the tenant of `row` is not on its way out, and
 * on `base` its schema is this row's (`spinajs:tenant:<id>:<token>`) and, by the `tables` it holds, has no copy of a
 * shared table. The caller reads `row` and `tables` at this open, never earlier.
 */
export async function assertTenantSchemaOpen(orm: Orm, base: OrmDriver, row: TenantModel, schema: string, tables: ReadonlySet<string>): Promise<void> {
  const tenant = row.id;
  if (row.state === 'deleting' || row.state === 'deleted') {
    throw new TenantUnavailable('inactive', `tenancy-orm: tenant "${tenant}" is ${row.state}; no connection of its schema is opened`);
  }
  const token = row.lifecycleRecord().schemaToken;
  const provisioner = await DI.resolve(TenantProvisioner);
  const name = base.Options.Name;
  const mark = await provisioner.owner(base, schema);
  if (!mark || mark.deleted || mark.tenant !== tenant || token === undefined || mark.token !== token) {
    throw new TenantUnavailable('inactive', `tenancy-orm: the schema "${schema}" is not marked for this row of tenant "${tenant}" on connection ${name} (${described(mark)}); run tenant:migrate ${tenant} to see how to mark a schema made by hand`);
  }
  const copies = await sharedCopiesIn(orm, base, schema, tables);
  if (copies.length > 0) {
    throw new TenantUnavailable('inactive', `tenancy-orm: the schema "${schema}" of tenant "${tenant}" holds ${copies.join(', ')}, a table of the shared schema of connection ${name}; drop it there`);
  }
}
