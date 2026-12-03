import { InvalidArgument } from '@spinajs/exceptions';
import { OrmException } from '../exceptions.js';
import { QueryMethod } from '../enums.js';
import type { ISelectQueryBuilder, ISort } from '../interfaces.js';
import { WhereQueryStatement } from '../statements.js';
import type { IQueryStatement } from '../statements.js';
import { QueryBuilder } from './base.js';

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
 * A where group that ends with no condition compiles to nothing, so a write would reach rows its caller did not mean to
 * name: a `where(function () {})` delete removed every row. Checked before the query middlewares run, like
 * {@link assertNarrowed}.
 */
export function refuseEmptyGroups(statement: string, table: string, statements: readonly IQueryStatement[]): void {
  for (const s of statements) {
    if (!WhereQueryStatement.isGroup(s)) {
      continue;
    }

    if (!s.Builder.hasCondition()) {
      throw new InvalidArgument(`${statement} of ${table}: a where group added no condition; leave the group out or give it one`);
    }

    refuseEmptyGroups(statement, table, s.Builder.Statements);
  }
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
