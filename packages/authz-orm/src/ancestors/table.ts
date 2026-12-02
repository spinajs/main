export const AUTHZ_RESOURCE_ANCESTOR_TABLE = 'authz_resource_ancestor';

/** One row per resource id a write locked: rows only authz-orm locks, so it never locks an application row. */
export const AUTHZ_RESOURCE_LOCK_TABLE = 'authz_resource_lock';

export interface AncestorRow {
  readonly resource_type: string;
  readonly resource_id: string;
  readonly ancestor_type: string;
  readonly ancestor_id: string;
  /** 1 = direct parent. */
  readonly depth: number;
}
