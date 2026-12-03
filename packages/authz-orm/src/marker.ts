import type { Permission, ResourceRef } from '@spinajs/authz';

/** What `.accessible()`, `.unscoped()` and `.withAccess()` (lane L4) declared on one builder. */
export interface AccessMarks {
  readonly accessible?: Permission;
  /** `.accessible(…, { onNone: 'empty' })`: a `none` plan matches no row instead of throwing. */
  readonly onNone?: 'empty';
  /** Request env for the access plans (`accessPlan`'s `env`). */
  readonly env?: Readonly<Record<string, unknown>>;
  readonly unscoped?: string;
  readonly withAccess?: readonly Permission[];
  /** `.withFields()`: the permission whose field set each row gets. */
  readonly withFields?: Permission;
  /** `.within()` calls: the refs of one call are OR-ed, the calls are AND-ed. */
  readonly within?: readonly (readonly ResourceRef[])[];
}

export const SUB_QUERY_ROWS = 'on a sub-query has no effect: it adds columns to the rows a query returns, and a sub-query returns none to the caller. Remove it from the sub-query; to filter a sub-query by access, call .accessible() on it';
