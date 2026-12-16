import { InvalidArgument } from '@spinajs/exceptions';
import { OrmException } from '../exceptions.js';
import { QueryMethod } from '../enums.js';
import type { ISelectQueryBuilder, ISort,IWhereBuilder } from '../interfaces.js';
import { ExistsQueryStatement, InQueryStatement, WhereQueryStatement } from '../statements.js';
import type { IQueryStatement } from '../statements.js';
import { QueryBuilder } from './base.js';
import type { SelectQueryBuilder } from './select.js';

/**
 * A `Relation.column` sort is compiled on the relation query, so the owner keeps an empty-column
 * slot (`awaits`) where it was requested; the relation's sort answers it (`fills`) when merged.
 */
export interface IRelationSort extends ISort {
  awaits?: symbol;
  fills?: symbol;
}

// Checked before the query middlewares run: one that adds its own WHERE (an ownership filter)
// would otherwise pass a statement the caller never narrowed.
export function assertNarrowed(statement: string, table: string, statements: IQueryStatement[], floor?: number) {
  if (floor !== undefined && statements.length <= floor) {
    throw new OrmException(`Refusing an unbounded ${statement} on ${table}; narrow it with where(), or use truncate() to clear the table`);
  }
}

/**
 * A where group that ends with no condition compiles to nothing. When the caller's where clause holds only such groups
 * the write would reach every row (`destroy().where(function () {})`), so it is refused; beside a condition the empty
 * group is dropped as a select drops it, and the write reaches the rows that condition names. A write without any
 * where statement keeps its own rules. Checked before the query middlewares run, like {@link assertNarrowed}.
 */
export function refuseWhereOfEmptyGroups(statement: string, table: string, statements: readonly IQueryStatement[]): void {
  if (onlyEmptyGroups(statements)) {
    throw new InvalidArgument(`${statement} of ${table}: its where groups added no condition, so it would reach every row; give one a condition, or write .where(true) to ${statement} every row`);
  }

  if (emptyUnderNegation(statements, false)) {
    throw new InvalidArgument(`${statement} of ${table}: a where group inside whereNot() added no condition; give it one or leave it out`);
  }
}

/**
 * A select compiled into a write's where clause (`whereIn(column, select)`, `whereExist(select)`, at any depth) whose own
 * where holds only groups that added no condition reads every row of its table, so it narrows the write by nothing. The
 * same rule as the write's own where applies; a sub-select with no where at all names every row on purpose and stays
 * allowed.
 */
export function refuseSubSelectsOfEmptyGroups(statement: string, table: string, statements: readonly IQueryStatement[]): void {
  for (const { sub, negated } of subSelectsOf(statements, false)) {
    if (onlyEmptyGroups(sub.Statements) || emptyUnderNegation(sub.Statements, negated)) {
      throw new InvalidArgument(`${statement} of ${table}: a sub-select of its where clause has where groups that added no condition, so it would read every row of ${sub.Table}; give one a condition`);
    }
  }
}

function onlyEmptyGroups(statements: readonly IQueryStatement[]): boolean {
  const groups = statements.some((s) => WhereQueryStatement.isGroup(s));
  const condition = statements.some((s) => !WhereQueryStatement.isGroup(s) || s.Builder.hasCondition());
  return groups && !condition;
}

/** `negated`: the sub-select sits under an odd number of NOTs (`whereNot()` groups, `NOT IN`, `NOT EXISTS`). */
function subSelectsOf(statements: readonly IQueryStatement[], negated: boolean): Array<{ sub: NonNullable<IQueryStatement['SubQuery']>; negated: boolean }> {
  return statements.flatMap((s) => {
    if (WhereQueryStatement.isGroup(s)) return subSelectsOf(s.Builder.Statements, negated !== s.Not);
    if (!s.SubQuery) return [];
    const inner = negated !== ((s instanceof ExistsQueryStatement || s instanceof InQueryStatement) && s.Not);
    return [{ sub: s.SubQuery, negated: inner }, ...subSelectsOf(s.SubQuery.Statements, inner)];
  });
}

/** NOT of a group whose OR-ed empty branch was dropped reaches rows NOT of the whole group would not. */
function emptyUnderNegation(statements: readonly IQueryStatement[], negated: boolean): boolean {
  return statements.some((s) => WhereQueryStatement.isGroup(s) && ((negated && !s.Builder.hasCondition()) || emptyUnderNegation(s.Builder.Statements, negated || s.Not)));
}

// These reach the SQL text unquoted, so a value outside the list is refused, not interpolated.
export function assertOneOf<T extends string>(value: T, allowed: readonly string[], clause: string): T {
  if (!allowed.includes(value)) {
    throw new InvalidArgument(`invalid ${clause} "${value}", expected one of: ${allowed.join(', ')}`);
  }

  return value;
}

// where.ts tells a select sub-query from a value list with this: importing builders/select.ts
// there would close a cycle, select.ts passes WhereBuilder to @use().
export function isSelectQuery(value: unknown): value is ISelectQueryBuilder {
  return value instanceof QueryBuilder && (value as unknown as { _method: QueryMethod })._method === QueryMethod.SELECT;
}

type CloneHook = (source: QueryBuilder, clone: QueryBuilder) => void;

// Set by Orm.resolve() from the registered query extensions; select.ts reads them here because
// importing extension-install.ts would close a cycle (it imports select.ts).
let cloneHooks: readonly CloneHook[] = [];

export function setCloneHooks(hooks: readonly CloneHook[]): void {
  cloneHooks = hooks;
}

export function runCloneHooks(source: QueryBuilder, clone: QueryBuilder): void {
  for (const hook of cloneHooks) hook(source, clone);
}

type MergeHook = (source: QueryBuilder, target: QueryBuilder) => void;

let mergeHooks: readonly MergeHook[] = [];

export function setMergeHooks(hooks: readonly MergeHook[]): void {
  mergeHooks = hooks;
}

export function runMergeHooks(source: QueryBuilder, target: QueryBuilder): void {
  for (const hook of mergeHooks) hook(source, target);
}

type SelectParts = Pick<ISelectQueryBuilder, 'Statements' | 'JoinStatements' | 'getColumns' | 'Relations'>;

/** Where a select holds sub-queries: conditions, joins, columns, and the to-one populates not folded into it yet. */
function partsOf(select: SelectParts): IQueryStatement[] {
  const pending = select.Relations.flatMap((relation) => {
    const waiting = relation.pendingQuery?.();
    return waiting === undefined ? [] : partsOf(waiting);
  });
  return [...select.Statements, ...select.JoinStatements, ...select.getColumns(), ...pending];
}

/** Runs the merge hooks for every select embedded in `statements` as compiled into `target`, depth first. */
export function foldEmbedded(statements: readonly IQueryStatement[], target: QueryBuilder): void {
  for (const statement of statements) {
    if (statement.SubQuery !== undefined) foldSelect(statement.SubQuery, target);
    foldEmbedded(statement.nested?.() ?? [], target);
  }
}

/** Runs the merge hooks for a select compiled into `target` and for every select embedded in it, depth first. */
export function foldSelect(select: SelectQueryBuilder, target: QueryBuilder): void {
  runMergeHooks(select, target);
  foldEmbedded(partsOf(select), target);
}

/** Runs the merge hooks for an update or a delete compiled into `target` and for every select in its conditions. */
export function foldWrite(write: QueryBuilder & Pick<IWhereBuilder<unknown>, 'Statements'>, target: QueryBuilder): void {
  runMergeHooks(write, target);
  foldEmbedded(write.Statements, target);
}

// Keyed by the statement, not by a builder: a many-to-many junction query takes over every statement of its target
// query, and only the groups the target had from its nested relations may leave the junction's group.
const relationGroups = new WeakSet<IQueryStatement>();

/** Marks `group` as the AND group a nested relation's conditions arrived in when merged into another query. */
export function markRelationGroup(group: IQueryStatement): void {
  relationGroups.add(group);
}

export function isRelationGroup(statement: IQueryStatement): boolean {
  return relationGroups.has(statement);
}
