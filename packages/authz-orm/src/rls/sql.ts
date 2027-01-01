import type { ResourceType } from '@spinajs/authz';

/** Transaction-local settings the session middleware sets (`set_config(name, value, true)`). */
export const RLS_SETTINGS = Object.freeze({
  /** JSON array of the subject keys the principal acts as (its own, its sets', its usersets'). */
  subjectKeys: 'spina.subject_keys',
  /** JSON array of the subject keys whose denies reach the principal, sent when they are not subjectKeys: a deny term reads those without it. */
  denySubjectKeys: 'spina.deny_subject_keys',
  /** JSON array of the roles whose permits count, sent only for a principal with a role ceiling: without it every role counts. */
  roleCeiling: 'spina.role_ceiling',
  /** JSON array of `{ type, id }`: the principal and its companions, as relation terms see them. */
  principal: 'spina.principal',
  /** 'on' under SYSTEM; honoured only by the bypass policy of the configured role. */
  bypass: 'spina.bypass',
});

export interface RlsTable {
  readonly type: ResourceType;
  /** The table the policies go on. */
  readonly table: string;
  readonly idColumn: string;
  readonly relations: (name: string) => { readonly column: string; readonly typeColumn?: string } | undefined;
  readonly ancestorTable: string;
}
