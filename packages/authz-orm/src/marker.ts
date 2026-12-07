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
