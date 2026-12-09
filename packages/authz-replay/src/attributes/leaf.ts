import { resourceKey } from '@spinajs/authz';
import type { AttributeLeafImage, ReplayChange } from '@spinajs/authz-ir';

type Row = Readonly<Record<string, unknown>>;

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLeaf = (v: unknown): boolean => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/** `value_json` is the column's JSON text in every image: a text column on every dialect, read raw. Anything else holds no value. */
function leafValue(raw: unknown): { value?: unknown } {
  if (typeof raw !== 'string') return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  return isLeaf(v) ? { value: v } : {};
}

/**
 * The leaf an `authz_scope_attribute` row image holds, in the shape lane L's changelog logged: `scope` the node's
 * resource key, `value` absent when `value_json` holds no scalar. Undefined for an image that names no leaf.
 */
export function leafImage(row: unknown): AttributeLeafImage | undefined {
  if (!isRow(row)) return undefined;
  const { scope_type: type, scope_id: id, path } = row;
  if (typeof type !== 'string' || typeof id !== 'string' || typeof path !== 'string') return undefined;
  // The store keeps a type-level node, $global among them, under scope_id ''.
  return { scope: resourceKey(id === '' ? { type } : { type, id }), path, ...leafValue(row.value_json) };
}

/** A change of the table with both images as leaves; an image that names no leaf becomes null, which the check reads as a gap. */
export function leafChange(change: ReplayChange): ReplayChange {
  return { ...change, payload: leafImage(change.payload) ?? null, before: leafImage(change.before) ?? null };
}
