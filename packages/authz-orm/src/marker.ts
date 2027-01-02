import type { Permission, ResourceRef } from '@spinajs/authz';
import type { QueryBuilder } from '@spinajs/orm';

/** The name authz-orm adds to `principalScopes` of every query it filters. */
const AUTHZ_SOURCE = 'authz';

/** Says that the rows of `query` depend on who is asking, so that no result cache keeps them. */
export function scopeToPrincipal(query: QueryBuilder): void {
  const scopes = query.Context.principalScopes ?? [];
  if (!scopes.includes(AUTHZ_SOURCE)) query.Context.principalScopes = [...scopes, AUTHZ_SOURCE];
}

/** Why an access mark cannot filter a select that calls `withRecursive()`. */
export const RECURSIVE_QUERY = 'on a recursive query (withRecursive()): its recursive part is built without the where, so the rows the walk adds would not be filtered. Load the tree with .unscoped(reason) and filter it, or read the rows the walk found with their own .accessible() query';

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
