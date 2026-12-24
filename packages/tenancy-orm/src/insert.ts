import { NotSupported } from '@spinajs/exceptions';
import type { InsertQueryBuilder } from '@spinajs/orm';
import { TenantMismatch, TenantRequired, isTenantId } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import type { TenantModelEntry } from './tenant-models.js';

/** Forces the tenant column on every row of an insert. In the all-tenants scope every row has to carry it already. */
export function stamp(query: InsertQueryBuilder, entry: TenantModelEntry, scope: TenantScope): void {
  const values = query.getColumnValues(entry.column);
  if (scope.kind === 'all') {
    const named = values.length > 0 && values.every((value) => typeof value === 'string' && value !== '');
    if (!named) throw new TenantRequired(`tenancy-orm: insert into ${entry.table} in the all-tenants scope must set ${entry.column} on every row`);
    // The check a tenant scope's id passes: a row under any other spelling is one no tenant ever reads.
    const malformed = values.find((value) => !isTenantId(value));
    if (malformed !== undefined) throw new TenantRequired(`tenancy-orm: insert into ${entry.table} in the all-tenants scope sets ${entry.column} ${JSON.stringify(malformed)}, which is no tenant id`);
    return;
  }
  // The update half of an upsert changes the row its conflict target finds, in whatever tenant that row is.
  if (query.Update || query.Replace) {
    throw new NotSupported(`tenancy-orm: insert into ${entry.table} with onDuplicate() or orReplace() could change a row of another tenant; upserts on tenant models are refused inside a tenant, so read the row first, then insert or update it`);
  }
  const tenant = scope.tenant.id;
  const other = values.find((value) => value !== undefined && value !== null && value !== tenant);
  if (other !== undefined) throw new TenantMismatch(`tenancy-orm: insert into ${entry.table} carries ${entry.column} ${JSON.stringify(other)} inside tenant ${JSON.stringify(tenant)}`);
  query.forceColumn(entry.column, tenant);
}
