import { AuthzConfigError, GLOBAL } from '@spinajs/authz';
import type { Permission, ResourceRef } from '@spinajs/authz';
import { GLOBAL_TYPE } from '@spinajs/authz-ir';
import type { ObjectRef, RelationName, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import { ROLE_RELATION_PREFIX, roleRelation, ruleCanMatch } from '@spinajs/authz-rbac';
import type { RuleDef } from '@spinajs/authz-rbac';
import { JsonValueConverter } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded, replayLimits } from '@spinajs/replay';

import { AUTHZ_REPLAY_DOMAIN } from '../index.js';

export type RowImage = Readonly<Record<string, unknown>>;

/** What replay reads of an `authz_assignment` row image. */
export interface Grant {
  readonly scope: ObjectRef;
  readonly role: string;
  readonly subject: TupleSubjectRef;
  readonly expiresAt: number | null;
}

/** The fields `ruleCanMatch` reads of an `authz_rule` row image. */
export type RuleMatch = Pick<RuleDef, 'kind' | 'resourceTypes' | 'permissions'>;

const isRecord = (v: unknown): v is RowImage => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isStrings = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every(isText);
const isRuleKind = (v: unknown): v is RuleDef['kind'] => v === 'restrict' || v === 'cap' || v === 'threshold';

/** The role an RBAC role relation holds (`role__editor` holds `editor`); undefined for any other name. */
export function roleOf(relation: RelationName): string | undefined {
  return relation.startsWith(ROLE_RELATION_PREFIX) && relation.length > ROLE_RELATION_PREFIX.length ? relation.slice(ROLE_RELATION_PREFIX.length) : undefined;
}

/** GLOBAL is `('$global', '')` in the table and `$global:$global` in the IR. */
const objectOf = (type: string, id: string): ObjectRef => ({ type, id: type === GLOBAL.type ? GLOBAL_TYPE : id });

export const scopeOf = (object: ObjectRef): ResourceRef => (object.type === GLOBAL_TYPE ? GLOBAL : { type: object.type, id: object.id });

/** A principal is `(type, id, '')`, a subject set `(scope type, scope id, role)`. */
const subjectOf = (type: string, id: string, role: string): TupleSubjectRef => (role === '' ? { type, id } : { ...objectOf(type, id), relation: roleRelation(role) });

// The history encoder writes a driver's Date as ISO text, and sqlite stores ISO text; a column the image lacks is not "no expiry".
function instant(v: unknown): number | null | undefined {
  if (v === null) return null;
  const ms = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

/** The grant an `authz_assignment` row image holds, or undefined when a column it needs is missing or does not decode. */
export function grantOf(image: unknown): Grant | undefined {
  if (!isRecord(image)) return undefined;
  const { role, scope_type, scope_id, subject_type, subject_id, subject_role } = image;
  if (!isText(role) || !isText(scope_type) || !isText(scope_id) || !isText(subject_type) || !isText(subject_id) || !isText(subject_role)) return undefined;
  const expiresAt = instant(image.expires_at);
  return expiresAt === undefined ? undefined : { scope: objectOf(scope_type, scope_id), role, subject: subjectOf(subject_type, subject_id, subject_role), expiresAt };
}

const json = new JsonValueConverter();

/** `kind` is a column; `resourceTypes` and `permissions` sit in `definition`, a TEXT column: JSON text from every driver. */
export function ruleOf(image: unknown): RuleMatch | undefined {
  if (!isRecord(image) || !isRuleKind(image.kind)) return undefined;
  const definition: unknown = json.fromDB(image.definition);
  if (!isRecord(definition)) return undefined;
  const { resourceTypes, permissions } = definition;
  if ((resourceTypes !== undefined && !isStrings(resourceTypes)) || (permissions !== undefined && !isStrings(permissions))) return undefined;
  return { kind: image.kind, ...(resourceTypes === undefined ? {} : { resourceTypes }), ...(permissions === undefined ? {} : { permissions }) };
}

/** A rule whose permission globs do not parse can match anything. */
export function canMatch(rule: RuleMatch, permission: Permission, type: TypeName): boolean {
  try {
    return ruleCanMatch(rule, permission, type);
  } catch (e) {
    if (e instanceof AuthzConfigError) return true;
    throw e;
  }
}

/** The current rows of `model` that match `where`, as the trail encodes a row; more than the key budget stops the replay. */
export async function currentRows(model: ModelBaseClass, where: RowImage): Promise<ReadonlyMap<string, RowImage>> {
  const { maxKeys } = replayLimits(AUTHZ_REPLAY_DOMAIN);
  const rows = await historyOf(model).currentWhere(where, maxKeys + 1);
  if (rows.size > maxKeys) throw new ReplayBudgetExceeded('maxKeys', rows.size);
  return rows;
}
