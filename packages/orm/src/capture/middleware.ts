import { Configuration } from '@spinajs/configuration-common';
import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { DeleteQueryBuilder, InsertQueryBuilder, TruncateTableQueryBuilder, UpdateQueryBuilder } from '../builders.js';
import type { QueryBuilder } from '../builders.js';
import { extractModelDescriptor } from '../descriptor.js';
import type { OrmDriver } from '../driver.js';
import type { LiveIndex } from '../introspection.js';
import { WriteCaptureLimitExceeded, WriteCaptureRequired } from '../exceptions.js';
import { QueryMiddleware, ValueConverter } from '../interfaces.js';
import { sqlDialectOf } from '../sql-dialect.js';
import { WriteObserver } from './contracts.js';
import type { CaptureInterest, CapturedRow, RowChange, WriteStatement } from './contracts.js';
import { lookupValue } from '../column-kind.js';
import { findColumn } from '../helpers.js';
import { columnKeyText, convertedKeyValue, countKeyless, insertedKeyTexts, lockedReads, upsertKeys, writeTargetKeyTexts } from './keys.js';
import type { KeyTexts } from './keys.js';
import { keylessRead, mergeReads, noReads, readRows } from './read.js';
import type { Reads } from './read.js';

interface Watch {
  readonly observer: WriteObserver;
  readonly interest: CaptureInterest;
}

interface Plan {
  readonly statement: WriteStatement;
  readonly table: string;
  readonly pk: string;
  readonly watches: readonly Watch[];
  readonly columns: readonly string[] | '*';
}

interface Pending {
  readonly plan: Plan;
  readonly before: Reads;
  /** An upsert's conflict columns, empty for any other statement; undefined when the rows of the upsert cannot be known. */
  readonly conflict: readonly string[] | undefined;
}

/** The write a builder runs, undefined for a builder that writes no model rows. */
export function writeStatementOf(query: QueryBuilder): WriteStatement | undefined {
  const model = query.Model;
  if (!model) return undefined;
  if (query instanceof InsertQueryBuilder) return { kind: 'insert', query, model };
  if (query instanceof UpdateQueryBuilder) return { kind: 'update', query, model };
  if (query instanceof DeleteQueryBuilder) return { kind: 'delete', query, model };
  return undefined;
}

function unionColumns(watches: readonly Watch[]): readonly string[] | '*' {
  const columns = new Set<string>();
  for (const { interest } of watches) {
    if (interest.columns === '*') return '*';
    for (const c of interest.columns) columns.add(c);
  }
  return [...columns];
}

/**
 * The observers registered for `statement`: those without `when` and those whose `when` accepts it, in registration
 * order. Resolved per statement, so the list follows DI.register, DI.unregister and DI.clearCache.
 */
const writeObserversOf = (statement: WriteStatement): WriteObserver[] => DI.resolve(Array.ofType(WriteObserver).for<WriteStatement>(statement));

const isTableList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((name: unknown) => typeof name === 'string');

/** The value of `db.WriteCapture.Required` as table names. Anything but a list of names throws: read as "no list", it would switch the check off. */
export function requiredTables(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!isTableList(value)) throw new InvalidOperation('write capture: db.WriteCapture.Required must be a list of table names');
  return value;
}

// One part of a table name, bare or quoted the way one of the dialects quotes.
const NAME_PART = /"([^"]*)"|`([^`]*)`|\[([^\]]*)\]|([^."`[\]]+)/y;

/** The table of a name (`invoice`, `public.invoice`, `"dbo"."invoice"`); undefined when no table part can be read. */
export function tablePart(name: string): string | undefined {
  for (let at = 0; ; at += 1) {
    NAME_PART.lastIndex = at;
    const part = NAME_PART.exec(name);
    if (!part) return undefined;
    at = NAME_PART.lastIndex;
    if (at === name.length) {
      const table = part.slice(1).find((group) => group !== undefined)?.trim();
      return table === '' ? undefined : table;
    }
    if (name.charAt(at) !== '.') return undefined;
  }
}

// Without case: MySQL, MSSQL and SQLite take `Invoice` and `invoice` for one table, so an exact match would fail open.
// Listing one of two tables that differ only by case guards both: the safe side. The schema is not compared either.
const tableKey = (name: string): string => (tablePart(name) ?? name).toLowerCase();
const sameTable = (a: string, b: string): boolean => a === b || tableKey(a) === tableKey(b);

/** The names of `required` that match none of `tables`. */
export function unmatchedTables(required: readonly string[], tables: readonly string[]): string[] {
  return required.filter((name) => !tables.some((table) => sameTable(table, name)));
}

function refuseUnobserved(statement: WriteStatement): void {
  const required = requiredTables(DI.get(Configuration)?.get<unknown>('db.WriteCapture.Required'));
  if (required.length === 0) return;
  const table = extractModelDescriptor(statement.model)?.TableName;
  if (table === undefined || !required.some((name) => sameTable(name, table))) return;
  throw new WriteCaptureRequired(`write capture: ${statement.model.name} writes ${table}, a table db.WriteCapture.Required lists, and no WriteObserver takes this ${statement.kind}; load the package that observes ${table} in this process or take the table off the list`);
}

function pastModelPhrase(query: QueryBuilder): string | undefined {
  if (query instanceof InsertQueryBuilder) return 'an insert';
  if (query instanceof UpdateQueryBuilder) return 'an update';
  if (query instanceof DeleteQueryBuilder) return 'a delete';
  if (query instanceof TruncateTableQueryBuilder) return 'a truncate';
  return undefined;
}

/** A write of a listed table that no observer is ever handed: a builder without a model, a truncate, a model builder pointed at another table. */
function refusePastModel(query: QueryBuilder): void {
  const phrase = pastModelPhrase(query);
  if (phrase === undefined) return;
  const required = requiredTables(DI.get(Configuration)?.get<unknown>('db.WriteCapture.Required'));
  if (required.length === 0) return;
  // Typed as a string, but unset until into(), in() or from() names the table.
  const table: string | undefined = query.Table;
  if (table === undefined) {
    throw new WriteCaptureRequired(`write capture: ${phrase} names no table and is refused: db.WriteCapture.Required lists tables; name its table, or write it with raw SQL where it must not be recorded`);
  }
  if (tablePart(table) === undefined) {
    throw new WriteCaptureRequired(`write capture: ${phrase} of ${table} is refused: db.WriteCapture.Required lists tables, and the table of this name cannot be read; name it as table, schema.table or with quoted parts, or write it with raw SQL where it must not be recorded`);
  }
  if (!required.some((name) => sameTable(name, table))) return;
  throw new WriteCaptureRequired(`write capture: ${phrase} of ${table}, a table db.WriteCapture.Required lists, does not go through the table's model, so no WriteObserver can take it; write it through its model, or with raw SQL where it must not be recorded`);
}

function writesOwnTable({ model, query }: WriteStatement): boolean {
  const table = extractModelDescriptor(model)?.TableName;
  return table !== undefined && sameTable(table, query.Table);
}

function planOf(query: QueryBuilder): Plan | undefined {
  const statement = writeStatementOf(query);
  if (statement === undefined || !writesOwnTable(statement)) refusePastModel(query);
  if (!statement) return undefined;
  const watches = writeObserversOf(statement).flatMap((observer) => {
    const interest = observer.interest(statement);
    return interest ? [{ observer, interest }] : [];
  });
  if (watches.length === 0) {
    refuseUnobserved(statement);
    return undefined;
  }
  const d = extractModelDescriptor(statement.model);
  if (!d || d.PrimaryKey.length !== 1) throw new InvalidOperation(`write capture: ${statement.model.name} needs a single-column primary key, it has ${d?.PrimaryKey.length ?? 0}`);
  return { statement, table: d.TableName, pk: d.PrimaryKey[0], watches, columns: unionColumns(watches) };
}

function maxRows(): number {
  const n = DI.get(Configuration)?.get<unknown>('db.WriteCapture.MaxRows', 0);
  return typeof n === 'number' && n > 0 ? n : Infinity;
}

function project(row: CapturedRow | undefined, pk: string, columns: readonly string[] | '*'): CapturedRow | undefined {
  if (row === undefined || columns === '*') return row;
  const wanted = new Set([pk, ...columns]);
  return Object.fromEntries(Object.entries(row).filter(([c]) => wanted.has(c)));
}

function changesOf(before: ReadonlyMap<string, CapturedRow>, after: ReadonlyMap<string, CapturedRow>): RowChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].map((id) => ({ id, before: before.get(id), after: after.get(id) }));
}

const isUpsert = (query: InsertQueryBuilder): boolean => query.Ignore === true || query.Replace || query.Update;

// Keyed by the model's column list, which the ORM replaces whenever it reloads the table (a migration that touched it).
// Only a list already read is shared: an upsert inside a savepoint that awaited another caller's read still in flight
// would wait for a statement queued behind its own savepoint.
const indexCache = new WeakMap<object, { readonly indexes: LiveIndex[] | undefined }>();

async function indexesOf(query: InsertQueryBuilder, plan: Plan): Promise<LiveIndex[] | undefined> {
  const descriptor = extractModelDescriptor(plan.statement.model);
  const key = descriptor?.Columns;
  const cached = key === undefined ? undefined : indexCache.get(key);
  if (cached !== undefined) return cached.indexes;
  // The database the write is qualified with, passed as the ORM passes it to tableInfo() when it reflects the model
  // (PostgreSQL reads its own `Database` as its default schema); `query.Driver` may be another connection of the server.
  const database = descriptor?.Connection ? DI.resolve<OrmDriver | undefined>('OrmConnection', [descriptor.Connection])?.Options.Database : undefined;
  const indexes = await query.Driver.tableIndexes?.(plan.table, database);
  if (key !== undefined) indexCache.set(key, { indexes });
  return indexes;
}

/**
 * The column flag Unique cannot be used: PostgreSQL and MySQL set it on every member of a composite unique index.
 * Undefined when a unique index has an expression or prefix part, which no column read can match.
 */
async function uniqueKeys(query: InsertQueryBuilder, plan: Plan): Promise<string[][] | undefined> {
  const live = await indexesOf(query, plan);
  if (!live) return [...(extractModelDescriptor(plan.statement.model)?.Indexes?.values() ?? [])].filter((i) => i.unique).map((i) => i.columns);
  const unique = live.filter((i) => i.unique && !i.primary);
  return unique.some((i) => i.inexact === true) ? undefined : unique.map((i) => i.columns);
}

const searchable = (query: InsertQueryBuilder, column: string): boolean => query.getColumnValues(column).every((v) => v === null || v === undefined || columnKeyText(query.Model && extractModelDescriptor(query.Model), column, v) !== undefined);

// ON CONFLICT (target) conflicts on its target only, any other unique key fails the statement; MySQL's ON DUPLICATE KEY
// UPDATE compiles no target and conflicts on every unique key.
const ARBITER_GRAMMARS = new Set(['PostgresQL', 'Sqlite']);

const grammarOf = (query: InsertQueryBuilder): string | undefined => sqlDialectOf(query.Driver.constructor as abstract new (...args: never[]) => unknown)?.grammar;

const arbiterOnly = (query: InsertQueryBuilder, target: readonly string[]): boolean => target.length > 0 && !query.Replace && query.Ignore !== true && ARBITER_GRAMMARS.has(grammarOf(query) ?? '');

/**
 * What an upsert may conflict on: the primary key, every single-column unique index and its own conflict target.
 * Undefined when it may conflict on a key over several columns or with an expression or prefix part, or supplies a
 * value no key text holds (a date, bytes).
 */
async function conflictColumns(query: InsertQueryBuilder, plan: Plan): Promise<string[] | undefined> {
  const target = query.Update && grammarOf(query) !== 'MySQL' ? query.DuplicateQueryBuilder.getColumn() : [];
  const unique = arbiterOnly(query, target) ? [] : await uniqueKeys(query, plan);
  if (unique === undefined) return undefined;
  const keys = [[plan.pk], ...unique, ...(target.length > 0 ? [target] : [])];
  if (keys.some((k) => k.length !== 1)) return undefined;
  const columns = [...new Set(keys.map(([c]) => c))];
  return columns.every((c) => searchable(query, c)) ? columns : undefined;
}

/** The rows holding a value the upsert supplies for one of its conflict columns: the rows it may update or replace. */
async function conflictingRows(query: InsertQueryBuilder, plan: Plan, columns: readonly string[]): Promise<Reads> {
  const reads: Reads[] = [];
  for (const column of columns) reads.push(await readRows(query.Driver, plan.statement.model, plan.table, plan.pk, plan.columns, upsertKeys(query, column), column, false, query.Database));
  const out = mergeReads(reads);
  refuseAbove(plan, out.rows.size + countKeyless(out.keyless), maxRows());
  return out;
}

/** Every row supplies a conflict value, so the rows the upsert wrote are found by those values after it. */
function everyRowConflicts(query: InsertQueryBuilder, columns: readonly string[]): boolean {
  const descriptor = query.Model && extractModelDescriptor(query.Model);
  const values = columns.map((column) => ({ column, values: query.getColumnValues(column) }));
  return query.Values.every((_, i) => values.some((v) => columnKeyText(descriptor, v.column, v.values.at(i)) !== undefined));
}

const STATEMENT_PHRASES: Readonly<Record<WriteStatement['kind'], string>> = { insert: 'an insert', update: 'an update', delete: 'a delete' };

function refuseAbove(plan: Plan, rows: number, max: number): void {
  if (rows > max) throw new WriteCaptureLimitExceeded(`write capture: ${STATEMENT_PHRASES[plan.statement.kind]} of ${plan.statement.model.name} reaches ${rows} rows, above db.WriteCapture.MaxRows (${max}); narrow the statement or raise the limit`);
}

/**
 * A driver that reads an integer key above 2^53 as a number has rounded it (node-sqlite3, mysql2 without
 * supportBigNumbers): bound back by the confinement, it names another row or none, and the statement would silently
 * skip the row the caller's where reached.
 */
function refuseRoundedKeys(plan: Plan, keyless: readonly unknown[]): void {
  const rounded = keyless.find((v): v is number => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v));
  if (rounded === undefined) return;
  throw new InvalidOperation(
    `write capture: ${STATEMENT_PHRASES[plan.statement.kind]} of ${plan.statement.model.name} reaches a row whose primary key the connection returned as ${String(rounded)}, a number outside the safe integer range that may have been rounded, so the statement cannot be confined to the rows it reaches; return such keys as strings or bigints, or keep keys within the safe range`,
  );
}

async function targetRows(query: QueryBuilder, plan: Plan, conflict: readonly string[] | undefined): Promise<Reads> {
  const max = maxRows();
  if (query instanceof InsertQueryBuilder) {
    refuseAbove(plan, query.Values.length, max);
    return conflict && conflict.length > 0 ? conflictingRows(query, plan, conflict) : noReads();
  }
  if (!(query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder)) return noReads();
  // One key above the limit is enough to refuse, so a runaway statement never loads all of its keys.
  const target = await writeTargetKeyTexts(query, plan.pk, max === Infinity ? undefined : max + 1);
  refuseAbove(plan, target.keys.length + target.keyless.length, max);
  refuseRoundedKeys(plan, target.keyless);
  confinedKeys.set(query, { pk: plan.pk, values: keyValues(query, plan, target) });
  const rows = await readRows(query.Driver, plan.statement.model, plan.table, plan.pk, plan.columns, target.keys, plan.pk, lockedReads(query.Driver), query.Database);
  return mergeReads([keylessRead(target.keyless), rows]);
}

interface Confinement {
  readonly pk: string;
  readonly values: readonly unknown[];
}

// Written by the capture's key select (order 91), applied by WriteCaptureConfinement, the last before hook.
const confinedKeys = new WeakMap<object, Confinement>();

function keyValues(query: UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>, plan: Plan, target: KeyTexts): unknown[] {
  const descriptor = extractModelDescriptor(plan.statement.model);
  const column = findColumn(descriptor?.Columns, plan.pk);
  const raw: unknown[] = [...target.keys.map((k) => convertedKeyValue(descriptor, plan.pk, k) ?? (column ? (lookupValue(column, k) ?? k) : k)), ...target.keyless];
  // whereIn() converts each value to the database form, so the keys read raw go in as the model holds them.
  const declared = descriptor?.Converters.get(plan.pk);
  const converter = declared && query.Container.resolve<ValueConverter>(declared.Class);
  const values = declared && converter ? raw.map((v): unknown => converter.fromDB(v, { [plan.pk]: v }, declared.Options)) : raw;
  // A list of numbers and strings travels as one parameter where it is long; a keyless value, and the bytes of a key
  // named through its converter, are bound on their own.
  const separate = target.keyless.length > 0 || raw.some((v) => typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'bigint');
  if (separate && values.length > query.Driver.MaxBindings) {
    throw new WriteCaptureLimitExceeded(`write capture: ${STATEMENT_PHRASES[plan.statement.kind]} of ${plan.statement.model.name} reaches ${values.length} rows, some with a key that has no key text, more than the ${query.Driver.MaxBindings} values one statement may bind on connection ${query.Driver.Options.Name}; narrow the statement`);
  }
  return values;
}

/** Undefined when the rows an insert wrote cannot be known. */
async function rowsAfter(query: QueryBuilder, { plan, before, conflict }: Pending, result: unknown): Promise<Reads | undefined> {
  // The statement's own rows, so the lock waits for nothing; a plain read would open MySQL's REPEATABLE READ snapshot
  // here, before the observers run.
  const lock = lockedReads(query.Driver);
  const byBeforeKeys = () => readRows(query.Driver, plan.statement.model, plan.table, plan.pk, plan.columns, [...before.rows.keys()], plan.pk, lock, query.Database);
  if (!(query instanceof InsertQueryBuilder)) return allDeleted(plan, before.rows, result) ? noReads() : byBeforeKeys();
  if (conflict === undefined) return undefined;
  const upsert = conflict.length > 0;
  // A row found before is read again by its key too: an update of its conflict column would hide it from the values.
  const conflicting = upsert ? mergeReads([await byBeforeKeys(), await conflictingRows(query, plan, conflict)]) : noReads();
  if (upsert && everyRowConflicts(query, conflict)) return conflicting;
  const keys = insertedKeyTexts(query, result, plan.pk);
  if (keys === undefined) return undefined;
  const inserted = await readRows(query.Driver, plan.statement.model, plan.table, plan.pk, plan.columns, keys.keys.filter((k) => !conflicting.rows.has(k)), plan.pk, lock, query.Database);
  return mergeReads([conflicting, keylessRead(keys.keyless), inserted]);
}

function rowsAffected(result: unknown): unknown {
  return typeof result === 'object' && result !== null && 'RowsAffected' in result ? result.RowsAffected : undefined;
}

const allDeleted = (plan: Plan, before: ReadonlyMap<string, CapturedRow>, result: unknown): boolean => plan.statement.kind === 'delete' && rowsAffected(result) === before.size;

/**
 * Reads the rows a write reaches before and after it, once for every interested `WriteObserver`, and hands each its
 * projection. Order 91: after authz-orm's ancestors (90), before its guard (95) and access lists (100).
 */
@Injectable(QueryMiddleware)
export class WriteCaptureMiddleware extends QueryMiddleware {
  public order = 91;

  private readonly plans = new WeakMap<object, Plan | null>();
  private readonly pending = new WeakMap<object, Pending>();

  transactional(query: QueryBuilder): boolean {
    return this.plan(query)?.watches.some((w) => w.interest.transactional) === true;
  }

  async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    const plan = this.plan(query);
    if (!plan) return;
    for (const w of plan.watches) await w.observer.prepare?.(plan.statement);
    const conflict = query instanceof InsertQueryBuilder && isUpsert(query) ? await conflictColumns(query, plan) : [];
    this.pending.set(query, { plan, conflict, before: await targetRows(query, plan, conflict) });
  }

  async afterQueryExecution(query: QueryBuilder, result: unknown): Promise<void> {
    const pending = this.pending.get(query);
    if (!pending) return;
    this.pending.delete(query);
    const { plan, before } = pending;
    const after = await rowsAfter(query, pending, result);
    const changes = after === undefined ? [] : changesOf(before.rows, after.rows);
    const keylessRows = after === undefined ? 0 : countKeyless([...before.keyless, ...after.keyless]);
    for (const { observer, interest } of plan.watches) {
      await observer.observe({
        ...plan.statement,
        driver: query.Driver,
        unknownKeys: after === undefined,
        keylessRows,
        rows: changes.map((c) => ({ id: c.id, before: project(c.before, plan.pk, interest.columns), after: project(c.after, plan.pk, interest.columns) })),
      });
    }
  }

  private plan(query: QueryBuilder): Plan | undefined {
    if (!this.plans.has(query)) this.plans.set(query, planOf(query) ?? null);
    return this.plans.get(query) ?? undefined;
  }
}

/**
 * Limits a captured update or delete to the rows the capture's key select read. Under READ COMMITTED the statement
 * would otherwise also change a row another transaction committed into its where after that select, and no observer
 * would see it. It runs last, so a check that copies the statement's own conditions (authz-orm's sync check, order
 * 100) still finds such a row. The conditions become one group first, so an OR among them cannot widen the key list;
 * an empty list compiles to `1 = 0`, as a query middleware cannot keep the statement from being sent.
 */
@Injectable(QueryMiddleware)
export class WriteCaptureConfinement extends QueryMiddleware {
  public order = Number.MAX_SAFE_INTEGER;

  beforeQueryExecution(query: QueryBuilder): void {
    const confinement = confinedKeys.get(query);
    if (!confinement || !(query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder)) return;
    confinedKeys.delete(query);
    const conditions = query.Statements.splice(0);
    if (conditions.length > 0) {
      query.where(function () {
        this.Statements.push(...conditions);
      });
    }
    query.whereIn(confinement.pk, [...confinement.values]);
  }
}
