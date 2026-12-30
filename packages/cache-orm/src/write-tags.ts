import { anyTag, partTag, rowTag } from '@spinajs/cache';
import { DeleteQueryBuilder, InStatement, InsertQueryBuilder, QueryBuilder, QueryContext, SelectQueryBuilder, ServerResponseMapper, SqlOperator, TruncateTableQueryBuilder, UpdateQueryBuilder, WhereBoolean, WhereQueryStatement, WhereStatement } from '@spinajs/orm';
import type { IQueryStatement, WriteHint } from '@spinajs/orm';
import { unique } from '@spinajs/util';
import { modelValue, rowTagKey, tagValue } from './tag-value.js';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry } from './cacheable-models.js';
import { blindTags } from './tags.js';

const isText = (value: string | undefined): value is string => value !== undefined;

/**
 * The cacheable table a statement writes, when it is a write the ORM can describe.
 * @internal
 */
export function writtenEntry(query: unknown): CacheableEntry | undefined {
  if (!(query instanceof QueryBuilder) || query instanceof SelectQueryBuilder) return undefined;
  const table: unknown = query.Table;
  return typeof table === 'string' && table !== '' ? query.Container.resolve(CacheableModels).ofTable(table) : undefined;
}

/** @internal */
export function rowsAffected(result: unknown): number | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const count: unknown = Reflect.get(result, 'RowsAffected');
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

function keyValues(term: IQueryStatement, key: string): readonly unknown[] | undefined {
  if (term instanceof WhereStatement && term.Column === key && term.Operator === SqlOperator.EQ) {
    const value: unknown = term.Value;
    return [value];
  }
  if (!(term instanceof InStatement) || term.Column !== key || term.Not) return undefined;
  const values: readonly unknown[] = term.Values;
  return values;
}

/** Rows named by a WHERE on the key; precise only without partitions, since a key does not tell a row's old partition. */
function keyTags(entry: CacheableEntry, query: UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>): string[] | undefined {
  if (entry.partitionBy.length > 0 || entry.primaryKey.length !== 1) return undefined;
  const key = entry.primaryKey[0];
  for (const term of andTerms(query.Statements)) {
    // Without a model the statement binds its values as they are, in the database form.
    const texts = keyValues(term, key)?.map((value) => tagValue(query.Model === undefined ? modelValue(entry.descriptor, key, value) : value));
    if (texts !== undefined && texts.length > 0 && texts.every(isText)) return [...unique(texts).map((text) => rowTag(entry.table, text)), anyTag(entry.table)];
  }
  return undefined;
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
  return texts.length === rows && texts.every(isText) ? texts : undefined;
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

/** The tags an executed write bumps; undefined when it changed nothing tracked. */
export function writeTags(query: unknown, result: unknown): string[] | undefined {
  const entry = writtenEntry(query);
  if (entry === undefined || !(query instanceof QueryBuilder)) return undefined;
  if (query instanceof TruncateTableQueryBuilder || query.QueryContext === QueryContext.Schema) return blindTags(entry);
  if (query instanceof InsertQueryBuilder) return insertTags(entry, query, result);
  if (rowsAffected(result) === 0) return undefined;
  return knownRowTags(entry, query) ?? blindTags(entry);
}

/** The tags of a write whose rows its hints or its WHERE on the key name; undefined when only a read would tell. */
export function knownRowTags(entry: CacheableEntry, query: unknown): string[] | undefined {
  if (!(query instanceof QueryBuilder)) return undefined;
  const hints = query.Context.writeHints;
  if (hints !== undefined) return hintTags(entry, hints);
  // An update that writes the key moves a row to a key its WHERE does not name.
  if (query instanceof UpdateQueryBuilder && entry.primaryKey.some((column) => Object.hasOwn(query.Value, column))) return undefined;
  if (query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) return keyTags(entry, query);
  return undefined;
}
