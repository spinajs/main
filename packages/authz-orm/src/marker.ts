import type { Permission, ResourceRef } from '@spinajs/authz';

const MARKS = Symbol.for('@spinajs/authz-orm:marks');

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

/** Why an access mark cannot filter a select that calls `withRecursive()`. */
export const RECURSIVE_QUERY = 'on a recursive query (withRecursive()): its recursive part is built without the where, so the rows the walk adds would not be filtered. Load the tree with .unscoped(reason) and filter it, or read the rows the walk found with their own .accessible() query';

export function marksOf(builder: object): AccessMarks | undefined {
  return (builder as Record<symbol, AccessMarks | undefined>)[MARKS];
}

export function setMarks(builder: object, marks: AccessMarks): void {
  Object.defineProperty(builder, MARKS, { value: Object.freeze({ ...marks }), configurable: true, writable: true, enumerable: false });
}
