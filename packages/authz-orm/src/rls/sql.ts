import type { ResourceType } from '@spinajs/authz';

/** Transaction-local settings the session middleware sets (`set_config(name, value, true)`). */
export const RLS_SETTINGS = Object.freeze({
  /** JSON array of the subject keys the principal acts as (its own, its sets', its usersets'). */
  subjectKeys: 'spina.subject_keys',
  /** JSON array of `{ type, id }`: the principal and its companions, as relation terms see them. */
  principal: 'spina.principal',
  /** 'on' under SYSTEM; honoured only by the bypass policy of the configured role. */
  bypass: 'spina.bypass',
});

export const pgIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export const pgLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;

export interface RlsTable {
  readonly type: ResourceType;
  /** The table the policies go on. */
  readonly table: string;
  readonly idColumn: string;
  readonly relations: (name: string) => { readonly column: string; readonly typeColumn?: string } | undefined;
  readonly ancestorTable: string;
}
