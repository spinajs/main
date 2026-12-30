import { RawQuery, hydratedValue, normalizePkTuple, pkColumns } from '@spinajs/orm';
import type { IModelDescriptor } from '@spinajs/orm';

// Every spelling Postgres accepts for a uuid: braces, upper case, a hyphen after any group of four digits or none.
const UUID_TEXT = /^\{?[0-9a-f]{4}(?:-?[0-9a-f]{4}){7}\}?$/;

/**
 * The text a cache tag uses for a column value, or `undefined` when the value has no text every dialect compares the same
 * way. Read sets and write hints both go through it, so a read and a write of one value name one tag.
 */
export function tagValue(value: unknown): string | undefined {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : undefined;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  // A numeric column matches '05' to the row of 5, whose tag is '5': only the canonical text names that tag.
  const asNumber = value.trim() === '' ? Number.NaN : Number(value);
  if (Number.isFinite(asNumber)) {
    return String(asNumber) === value ? value : undefined;
  }

  // Default MySQL and SQL Server collations, CHAR(n), citext and uuid columns ignore case, trailing padding and the
  // uuid form. Folding only merges tags (more misses); toLowerCase() is the same in every locale.
  const folded = value.trimEnd().toLowerCase();
  if (!UUID_TEXT.test(folded)) {
    return folded;
  }

  const hex = folded.replace(/[{}-]/g, '');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A value in its database form (an insert payload, a reported key, a captured row) as a reader of the model names it.
 * `undefined` when the column's converter cannot read it, so it never counts as a known NULL.
 */
export function modelValue(descriptor: IModelDescriptor, column: string, stored: unknown): unknown {
  if (stored === null || stored === undefined || stored instanceof RawQuery) return stored;
  return hydratedValue(descriptor, column, { [column]: stored }) ?? undefined;
}

/** The tag text of a primary key value (a scalar, or a tuple or object for a composite key); `undefined` when a part has none. */
export function rowTagKey(descriptor: IModelDescriptor, primaryKey: unknown): string | undefined {
  if (pkColumns(descriptor).length === 0) {
    return undefined;
  }

  const parts = normalizePkTuple(descriptor, primaryKey).map(tagValue);
  if (!parts.every((part): part is string => part !== undefined)) {
    return undefined;
  }

  return parts.length === 1 ? parts[0] : JSON.stringify(parts);
}
