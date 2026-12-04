import { GLOBAL } from '@spinajs/authz';
import { AUTHZ_POLICY_TABLE, DB_POLICY_STORE_NAME } from '@spinajs/authz-abac';
import { instantFromDb } from '@spinajs/orm';

const JSON_COLUMNS = ['permissions', 'resource_types', 'principal_types', 'actor_types', 'condition', 'fields'] as const;

type Row = Readonly<Record<string, unknown>>;

/** The policy `recordToPolicy` gives for the same row, or why the image holds none. */
export type PolicyOfRow = { readonly policy: Readonly<Record<string, unknown>> } | { readonly unreadable: string };

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

function parsed(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

const notParsing = (column: string, text: string): string => `${AUTHZ_POLICY_TABLE}: a row holds a JSON column that does not parse (${column}: ${JSON.stringify(text.slice(0, 40))})`;

// The columns are text, so an image holds the text the store wrote; a driver that parsed it hands the value.
function jsonOf(row: Row, column: (typeof JSON_COLUMNS)[number]): { readonly value: unknown } | string {
  const v = row[column];
  if (v === undefined || v === null) return { value: null };
  if (typeof v !== 'string') return { value: v };
  const p = parsed(v);
  if (p === undefined) return notParsing(column, v);
  // No policy column holds a bare string; the store's own read (hydrateRecords) refuses one as well, naming the parsed string.
  if (typeof p.value === 'string') return notParsing(column, p.value);
  return p;
}

function expiresOf(row: Row): { readonly value: Date | undefined } | string {
  const v = row.expires_at;
  if (v === undefined || v === null) return { value: undefined };
  const at = instantFromDb(v);
  // The text hydrateRecords refuses such a row with, so lane L's store gap and this one read alike.
  return at === null ? `${AUTHZ_POLICY_TABLE}: the expires_at of policy ${JSON.stringify(row.id)} is not a datetime the store can read` : { value: at.toJSDate() };
}

function scopeOf(row: Row): unknown {
  const { scope_type: type, scope_id: id } = row;
  if (type === GLOBAL.type && id === '') return undefined;
  return id === '' ? { type } : { type, id };
}

const optional = (key: string, v: unknown): Record<string, unknown> => (v === undefined || v === null ? {} : { [key]: v });

/** A row image of `authz_policy` as the policy `loadPolicy` checks: the rules of `recordToPolicy`, over raw column values. */
export function policyOfRow(image: unknown): PolicyOfRow {
  if (!isRow(image)) return { unreadable: `${AUTHZ_POLICY_TABLE}: a row image is not an object` };
  const json: Record<string, unknown> = {};
  for (const column of JSON_COLUMNS) {
    const v = jsonOf(image, column);
    if (typeof v === 'string') return { unreadable: v };
    json[column] = v.value;
  }
  const expires = expiresOf(image);
  if (typeof expires === 'string') return { unreadable: expires };
  return {
    policy: {
      id: image.id,
      effect: image.effect,
      permissions: json.permissions,
      ...optional('resourceTypes', json.resource_types),
      ...optional('principalTypes', json.principal_types),
      ...optional('actorTypes', json.actor_types),
      ...optional('scope', scopeOf(image)),
      ...optional('when', json.condition),
      ...optional('fields', json.fields),
      ...optional('reason', image.reason),
      ...optional('priority', image.priority),
      ...optional('expiresAt', expires.value),
      source: DB_POLICY_STORE_NAME,
    },
  };
}
