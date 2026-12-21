import type { ResourceRef } from '@spinajs/authz';
import type { ISelectQueryBuilder, OrmDriver } from '@spinajs/orm';

import { scopeToColumns } from './columns.js';
import { whereLive } from './queries.js';
import { AUTHZ_ASSIGNMENT_TABLE } from './tables.js';

export interface AssignmentHoldersFilter {
  /** The type of the principals, such as `user`. */
  readonly subjectType: string;
  /** Any of these roles; an empty list selects nobody. */
  readonly roles: readonly string[];
  /** Exactly this scope: no ancestor counts. */
  readonly scope: ResourceRef;
  readonly at: Date;
}

/**
 * The ids of the principals `AssignmentStore.holders()` finds in `authz_assignment`, as a subquery for a
 * `whereIn(<id column>, ...)`. Subject sets are left out, not expanded. A subquery runs on the connection of the query
 * around it, so `driver` is that query's, and assignments kept on another connection are missed.
 */
export function assignmentHoldersQuery(driver: OrmDriver, filter: AssignmentHoldersFilter): ISelectQueryBuilder<unknown> {
  const query = driver
    .select<unknown>()
    .from(AUTHZ_ASSIGNMENT_TABLE)
    .columns(['subject_id'])
    .where({ subject_type: filter.subjectType, subject_role: '', ...scopeToColumns(filter.scope) })
    .whereIn('role', [...filter.roles]);
  whereLive(query, filter.at);
  return query;
}
