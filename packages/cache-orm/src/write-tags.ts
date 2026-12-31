import { anyTag, partTag, rowTag } from '@spinajs/cache';
import { DeleteQueryBuilder, InsertQueryBuilder, QueryBuilder, QueryContext, ServerResponseMapper, TruncateTableQueryBuilder, UpdateQueryBuilder, WhereBoolean, WhereQueryStatement } from '@spinajs/orm';
import type { IQueryStatement, WriteHint } from '@spinajs/orm';
import { asPlainObject, isDefined, unique } from '@spinajs/util';
import { modelValue, rowTagKey, tagValue } from './tag-value.js';
import type { CacheableEntry } from './cacheable-models.js';
import { valuesOn } from './read-set.js';
import { blindTags } from './tags.js';

/**
 * The affected rows a driver reported. `rowsAffected()` of the ORM answers 0 for an unknown count, which here means "changed nothing".
 * @internal
 */
export function reportedCount(result: unknown): number | undefined {
  const count = asPlainObject(result)?.RowsAffected;
  return typeof count === 'number' ? count : undefined;
}

/**
 * False for a value that is not NULL and has no tag text ('05', true, a date, a raw expression, a column left to its
 * default): the database may store it as a value a reader's tag names, so the partition cannot be named here.
 */
function pushPart(tags: string[], entry: CacheableEntry, column: string, value: unknown): boolean {
  if (value === null) return true;
  const text = tagValue(value);
  if (text === undefined) return false;
  tags.push(partTag(entry.table, column, text));
  return true;
}

/** The partitions a row was in and, where written, is in now; undefined when an old or a new value cannot be named. */
export function partitionTags(entry: CacheableEntry, hint: WriteHint): string[] | undefined {
  const tags: string[] = [];
  for (const column of entry.partitionBy) {
    if (hint.before === undefined || !Object.hasOwn(hint.before, column)) return undefined;
    if (!pushPart(tags, entry, column, Reflect.get(hint.before, column))) return undefined;
    if (hint.after !== undefined && Object.hasOwn(hint.after, column) && !pushPart(tags, entry, column, Reflect.get(hint.after, column))) return undefined;
  }
  return tags;
}

function hintTags(entry: CacheableEntry, hints: readonly WriteHint[]): string[] | undefined {
  const tags: string[] = [];
  for (const hint of hints) {
    const id = rowTagKey(entry.descriptor, hint.key);
    const parts = id === undefined ? undefined : partitionTags(entry, hint);
    if (id === undefined || parts === undefined) return undefined;
    tags.push(rowTag(entry.table, id), ...parts);
  }
  return unique([...tags, anyTag(entry.table)]);
}

/**
 * The terms every changed row satisfies: no OR after the first statement, non-negated AND groups opened. A level with a
 * whereOnJoin() condition gives none: whether a compiler puts it in the WHERE is the compiler's choice.
 */
function andTerms(statements: readonly IQueryStatement[]): IQueryStatement[] {
  if (statements.some((statement) => statement.OnJoin === true)) return [];
  if (statements.slice(1).some((statement) => statement.Boolean === WhereBoolean.OR)) return [];
  return statements.flatMap((statement) => (WhereQueryStatement.isGroup(statement) && !statement.Not ? andTerms(statement.Builder.Statements) : [statement]));
}

/** Rows named by a WHERE on the key; precise only without partitions, since a key does not tell a row's old partition. */
function keyTags(entry: CacheableEntry, query: UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>): string[] | undefined {
  if (entry.partitionBy.length > 0 || entry.primaryKey.length !== 1) return undefined;
  const key = entry.primaryKey[0];
  // Without a model the statement binds its values as they are, in the database form.
  const text = query.Model === undefined ? (value: unknown) => tagValue(modelValue(entry.descriptor, key, value)) : tagValue;
  const keys = valuesOn(andTerms(query.Statements), key, text);
  return keys === undefined ? undefined : [...keys.map((id) => rowTag(entry.table, id)), anyTag(entry.table)];
}

/** The keys the connection reports for an insert, by its dialect's own rule: one per row, or none at all. */
function reportedKeys(query: InsertQueryBuilder, result: unknown, column: string): unknown[] {
  const keys = query.Container.resolve(ServerResponseMapper).insertedKeys(result, query);
  return keys === undefined ? [] : keys.map((key): unknown => Reflect.get(key, column));
}

/** The key text of every row; [] for a key no read can name (none or composite); undefined when one is unknown. */
function insertKeyTexts(entry: CacheableEntry, query: InsertQueryBuilder, result: unknown): string[] | undefined {
  if (entry.primaryKey.length !== 1) return [];
  const column = entry.primaryKey[0];
  const rows = query.Values.length;
  const given = query.getColumnValues(column).filter((value) => value !== undefined && value !== null);
  let ids: unknown[] = [];
  if (given.length === rows) ids = given;
  else if (given.length === 0) ids = reportedKeys(query, result, column);
  const texts = ids.map((id) => tagValue(modelValue(entry.descriptor, column, id)));
  return texts.length === rows && texts.every(isDefined) ? texts : undefined;
}

function insertTags(entry: CacheableEntry, query: InsertQueryBuilder, result: unknown): string[] {
  // An upsert may change a row the payload does not name.
  if (query.Update || query.Replace) return blindTags(entry);
  const keys = insertKeyTexts(entry, query, result);
  if (keys === undefined) return blindTags(entry);
  const tags = keys.map((key) => rowTag(entry.table, key));
  for (const column of entry.partitionBy) {
    const values = query.getColumnValues(column);
    if (values.length === 0) return blindTags(entry);
    for (const value of values) {
      if (!pushPart(tags, entry, column, modelValue(entry.descriptor, column, value))) return blindTags(entry);
    }
  }
  return unique([...tags, anyTag(entry.table)]);
}

/** The tags an executed write to the table of `entry` bumps; undefined when it changed nothing. */
export function writeTags(entry: CacheableEntry, query: QueryBuilder, result: unknown): string[] | undefined {
  if (query instanceof TruncateTableQueryBuilder || query.QueryContext === QueryContext.Schema) return blindTags(entry);
  if (query instanceof InsertQueryBuilder) return insertTags(entry, query, result);
  if (reportedCount(result) === 0) return undefined;
  return knownRowTags(entry, query) ?? blindTags(entry);
}

/** The tags of a write whose rows its hints or its WHERE on the key name; undefined when only a read would tell. */
export function knownRowTags(entry: CacheableEntry, query: QueryBuilder): string[] | undefined {
  const hints = query.Context.writeHints;
  if (hints !== undefined) return hintTags(entry, hints);
  // An update that writes the key moves a row to a key its WHERE does not name.
  if (query instanceof UpdateQueryBuilder && entry.primaryKey.some((column) => Object.hasOwn(query.Value, column))) return undefined;
  if (query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) return keyTags(entry, query);
  return undefined;
}
