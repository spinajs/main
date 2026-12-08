import type { ResourceEntry } from '@spinajs/authz-orm';
import { UuidConverter, extractModelDescriptor, findColumn, lookupValue } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';

/** A relation column of a resource: `@Parent` (relation `parent`), `@Owner` or `@Relation`. `@Self` is not replayed. */
export interface RelationColumn {
  readonly relation: string;
  readonly column: string;
  /** The type of the referenced object, when the column alone says it. */
  readonly type?: string;
  readonly typeColumn?: string;
}

export interface Target {
  readonly type: string;
  readonly id: string;
}

/** What one relation column of a row holds: a target, none, or why that cannot be told. */
export type ColumnValue = { readonly target: Target | null } | { readonly unreadable: string };

/** One relation column of one row as replay compares it. A row that holds no target is an image too (`target: null`), so a change of another column of the row is still compared with this one; only a missing row has no image. */
export type ColumnImage = { readonly entity: string; readonly column: string; readonly target: Target | null } | { readonly entity: string; readonly column: string; readonly unreadable: string };

type Row = Readonly<Record<string, unknown>>;

export const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

const isBytes = (v: unknown): v is { readonly $bytes: string } => isRow(v) && typeof v.$bytes === 'string';

// authz-orm keeps changelogColumns out of its index; the columns are the same ones, so a column read means the same here.
export function relationColumns(entry: ResourceEntry): RelationColumn[] {
  const out: RelationColumn[] = entry.parents.map((p) => ({ relation: 'parent', column: p.column, type: p.type }));
  if (entry.owner) out.push({ relation: 'owner', column: entry.owner.column, ...(entry.owner.typeColumn ? { typeColumn: entry.owner.typeColumn } : { type: 'user' }) });
  for (const [relation, c] of Object.entries(entry.relations ?? {})) out.push({ relation, column: c.column, ...(c.typeColumn ? { typeColumn: c.typeColumn } : { type: 'user' }) });
  return out;
}

/** The columns a registration records: every relation column and its type column. */
export const recordedColumns = (columns: readonly RelationColumn[]): string[] => [...new Set(columns.flatMap((c) => (c.typeColumn ? [c.column, c.typeColumn] : [c.column])))];

/** The relation `ormToIR` names the column: `parent_<column>` when the model has several `@Parent` columns. */
export const irRelation = (entry: ResourceEntry, c: RelationColumn): string => (c.relation === 'parent' && entry.parents.length > 1 ? `parent_${c.column}` : c.relation);

export function storedAsUuidBytes(model: ModelBaseClass, column: string): boolean {
  const converter = extractModelDescriptor(model)?.Converters.get(column)?.Class;
  return converter !== undefined && (converter === UuidConverter || converter.prototype instanceof UuidConverter);
}

/** A key value as text: what history names a row by, and what authz-orm's `idText` reads. */
export function idText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? String(value) : undefined;
  if (typeof value === 'bigint') return value.toString();
  return undefined;
}

// null: no target; undefined: a value that is no id. An image holds what @Uuid() stores as { $bytes }.
function idIn(model: ModelBaseClass, column: string, value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  const text = idText(value);
  if (text !== undefined) return text;
  // authz-orm reads an unsafe integer as no target, so the decision read none either.
  if (typeof value === 'number') return null;
  return isBytes(value) && storedAsUuidBytes(model, column) ? new UuidConverter().fromDB(Buffer.from(value.$bytes, 'base64')) : undefined;
}

/** A relation column of a row image or of a current row encoded as one. */
export function columnValue(model: ModelBaseClass, c: RelationColumn, row: Row): ColumnValue {
  if (!Object.hasOwn(row, c.column)) return { unreadable: `${c.column} is not recorded` };
  const id = idIn(model, c.column, row[c.column]);
  if (id === undefined) return { unreadable: `${c.column} holds a value that is no id` };
  if (id === null) return { target: null };
  if (c.typeColumn === undefined) return { target: { type: c.type ?? '', id } };
  if (!Object.hasOwn(row, c.typeColumn)) return { unreadable: `${c.typeColumn} is not recorded` };
  const type = row[c.typeColumn];
  // As authz-orm reads a row: a type column that holds no string gives type ''.
  return { target: { type: typeof type === 'string' ? type : '', id } };
}

/** The value to find `id` by in `column`, or undefined when no row can hold it (it is left out rather than bound). */
export function lookupIn(model: ModelBaseClass, column: string, id: string): string | number | Uint8Array | undefined {
  if (storedAsUuidBytes(model, column)) return new UuidConverter().toDB(id) ?? undefined;
  const c = findColumn(extractModelDescriptor(model)?.Columns, column);
  return c ? lookupValue(c, id) : id;
}
