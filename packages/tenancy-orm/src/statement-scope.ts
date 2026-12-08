import type { QueryBuilder } from '@spinajs/orm';
import { tenantScope } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

/** `.acrossTenants(reason)` is the all-tenants scope of one statement. */
export function statementScope(query: QueryBuilder): TenantScope | undefined {
  const reason = query.Context.tenancy?.across;
  // A blank reason can only have been written past .acrossTenants(): it is no mark, the statement stays in its scope.
  return reason === undefined || reason.trim() === '' ? tenantScope() : { kind: 'all', reason };
}
