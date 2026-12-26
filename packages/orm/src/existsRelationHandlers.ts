/* eslint-disable prettier/prettier */
import { Injectable } from '@spinajs/di';
import { Lazy } from '@spinajs/util';
import { RelationType } from './interfaces.js';
import type { IRelationDescriptor, IModelStatic, ISelectQueryBuilder, IWhereBuilder } from './interfaces.js';
import { RawQuery } from './builders/raw.js';
import { QueryBuilder } from './builders/base.js';
import type { WhereBuilder } from './builders/where.js';
import { extractModelDescriptor } from './descriptor.js';
import type { WhereFunction } from './types.js';
import { quoterOf } from './quoting.js';
import type { IdentifierQuoter } from './quoting.js';

/**
 * Strategy that builds the EXISTS / NOT EXISTS clause for one relation type.
 *
 * Resolved via `Array.ofType(ExistsRelationHandler)` and dispatched by `rel.Type` from
 * `WhereBuilder.buildExistsClause`; the last handler registered for a type wins. Implementations either:
 *  - mutate the outer builder directly and return `undefined` (eg. {@link RelationType.One}
 *    without a callback adds `FK IS NOT NULL`, or `FK IS NULL` when negated; no sub-query), or
 *  - return a correlated sub-query that the caller wraps in EXISTS/NOT EXISTS.
 */
export abstract class ExistsRelationHandler {
  public abstract get Type(): RelationType;

  /**
   * @param negated - `true` for `whereNotExists`: the caller wraps a returned sub-query in NOT EXISTS, but a handler
   *   that writes its condition on `builder` itself has to negate that condition on its own.
   */
  public abstract apply<R>(builder: WhereBuilder<any>, rel: IRelationDescriptor, relationName: string, callback?: WhereFunction<R>, negated?: boolean): ISelectQueryBuilder | undefined;
}

/**
 * Resolves the correlated source column a to-many relation joins on, eg. `"users"."Id"` in the
 * driver's own quoting: the relation's `PrimaryKey`, the model's key when the relation names none.
 * Falls back to the source descriptor's `TableName` when neither the builder nor its parent
 * has an alias set, matching the legacy behaviour of `whereExist` / `whereNotExists`.
 */
function sourcePKeyRef(quoter: IdentifierQuoter, builder: WhereBuilder<any>, tDesc: { TableName: string; PrimaryKey: string[] }, rel: IRelationDescriptor): string {
  return sourceColumnRef(quoter, builder, tDesc, rel.PrimaryKey ?? tDesc.PrimaryKey[0]);
}

/**
 * Resolves an arbitrary correlated column on the source side, eg. `"entries"."group_id"`.
 *
 * {@link RelationType.One} correlates on the source's FOREIGN key rather than its primary
 * key, so it cannot reuse {@link sourcePKeyRef}. Both share the alias resolution: the
 * builder's alias, its parent's, or the source table name.
 */
function sourceColumnRef(quoter: IdentifierQuoter, builder: WhereBuilder<any>, tDesc: { TableName: string }, column: string): string {
  const sourceAlias = builder.TableAlias ?? tDesc.TableName;
  return `${quoter.quote(sourceAlias)}.${quoter.quote(column)}`;
}

/**
 * The outer builder a correlated sub-query must point at when its predicate is compiled.
 *
 * `context` is the builder the lazy predicate is being evaluated against; its
 * `CorrelationSource` is rebound every time the OWNING query is cloned, so it names the right
 * outer query on a clone. `fallback` is the builder captured when the sub-query was first
 * built, kept for sub-queries that were assembled without going through the link.
 *
 * Reading the captured `fallback` FIRST was Defect B: a cloned count query correlated against
 * the query it was cloned from, whose alias had since been changed by `populate()`.
 */
function correlationSource(context: unknown, fallback: WhereBuilder<any>): WhereBuilder<any> {
  return ((context as ISelectQueryBuilder)?.CorrelationSource as WhereBuilder<any>) ?? fallback;
}

/** A where-builder seen from a relation sub-query: a group leads to its query, a sub-query to the builder it correlates with. */
interface EnclosingQuery {
  readonly TableAlias?: string;
  readonly Parent?: unknown;
  readonly CorrelationSource?: unknown;
}

function enclosing(value: unknown): EnclosingQuery | undefined {
  return typeof value === 'object' && value !== null ? value : undefined;
}

/**
 * `<table>_exists`, unless a query the sub-query is nested in already reads under that alias: inside it the inner alias
 * would shadow the outer one and the correlation would compare a row with itself. Then the first free
 * `<table>_exists<n>`, counted along the chain of enclosing queries, as a populate path names nested relations.
 */
function existsAlias(builder: EnclosingQuery, table: string): string {
  const taken = new Set<string>();
  const seen = new Set<EnclosingQuery>();
  for (let current: EnclosingQuery | undefined = builder; current !== undefined && !seen.has(current); current = enclosing(current.Parent ?? current.CorrelationSource)) {
    seen.add(current);
    if (current.TableAlias) taken.add(current.TableAlias);
  }

  const alias = `${table}_exists`;
  let level = 2;
  let free = alias;
  while (taken.has(free)) {
    free = `${alias}${level++}`;
  }
  return free;
}

/** The query a where-builder belongs to: a group's parents end at it. */
function queryRoot(builder: unknown): EnclosingQuery | undefined {
  let root = enclosing(builder);
  for (let parent = enclosing(root?.Parent); parent !== undefined; parent = enclosing(parent.Parent)) {
    root = parent;
  }
  return root;
}

/**
 * The alias a many-to-many target joins under, when the default would shadow the join the condition is written in: a
 * callback that writes the relation again runs on the target's join builder, which knows no enclosing sub-query, and
 * under the same `$Model$` the inner junction would correlate with its own join.
 */
function nestedTargetAlias(builder: EnclosingQuery, rel: IRelationDescriptor): string | undefined {
  const root = queryRoot(builder);
  if (!(root instanceof QueryBuilder)) {
    return undefined;
  }

  const { execution, model, connection } = root.state();
  if (execution.kind !== 'merged' || execution.into !== 'join' || model !== rel.TargetModel) {
    return undefined;
  }

  const separator = connection.Options.AliasSeparator ?? '';
  const name = extractModelDescriptor(rel.TargetModel)?.Name ?? rel.Name;
  const outer = root.TableAlias || `${separator}${name}${separator}`;
  let level = 2;
  while (`${separator}${name}${level}${separator}` === outer) {
    level++;
  }
  return `${separator}${name}${level}${separator}`;
}

/** The join builder learns its alias before the callback runs, so a relation written again inside it can avoid that alias. */
function aliasedJoinCallback<R>(alias: string, callback: WhereFunction<R>): WhereFunction<R> {
  return function (this: IWhereBuilder<R>) {
    const root = queryRoot(this);
    if (root instanceof QueryBuilder) {
      root.setAlias(alias);
    }
    callback.call(this);
  };
}

/**
 * Marks the correlation predicate just pushed as the ORM's own, so an OR of the callback stays in a group before it:
 * `( a OR b ) AND <correlation>`. The flag sits on the lazy statement itself: the predicate it builds lives on a clone.
 */
function markCorrelation(relQuery: ISelectQueryBuilder): void {
  const correlation = relQuery.Statements.at(-1);
  if (correlation) correlation.Scope = true;
}

@Injectable(ExistsRelationHandler)
export class OneExistsRelationHandler extends ExistsRelationHandler {
  public get Type(): RelationType {
    return RelationType.One;
  }

  public apply<R>(builder: WhereBuilder<any>, rel: IRelationDescriptor, _relationName: string, callback?: WhereFunction<R>, negated = false): ISelectQueryBuilder | undefined {
    // Without a callback only the key is tested: a key to a missing, soft-deleted or filtered-out
    // parent counts as a parent. A callback, even an empty one, reads the parent through its query.
    if (!callback) {
      if (negated) {
        builder.whereNull(rel.ForeignKey);
      } else {
        builder.whereNotNull(rel.ForeignKey);
      }
      return undefined;
    }

    // NOT EXISTS is already true for a NULL key, which no parent row correlates with, so the
    // negated form must not drop those rows with `IS NOT NULL`.
    if (!negated) {
      builder.whereNotNull(rel.ForeignKey);
    }

    /**
     * Correlated EXISTS, NOT a join.
     *
     * This ran as `builder.rightJoin(...)` on the OUTER builder, which only ever worked on
     * selects: `UpdateQueryBuilder` mixes in `WhereBuilder` alone and `DeleteQueryBuilder`
     * adds only `LimitBuilder`, so neither defines `rightJoin`. The rbac middleware runs
     * `afterQueryCreation` on all three builder types, so any model reaching ownership
     * through a belongsTo threw a TypeError the moment it was updated or deleted, and had
     * to hand-roll the correlation in raw SQL instead.
     *
     * EXISTS is also the semantics the method name promises: the join form leaked the
     * joined table's columns into the outer result and turned an existence test into a
     * row-multiplying join.
     */
    const tDesc = (builder.Model as unknown as IModelStatic).getModelDescriptor();
    const alias = existsAlias(builder, rel.TargetModel.getModelDescriptor().TableName);

    const relQuery = rel.TargetModel.query().setAlias(alias).correlateWith(builder);

    // lazy, so the outer alias is resolved at compile time - it may be assigned after this
    // handler runs. Both sides stay alias-qualified so a callback that joins further tables
    // cannot make the correlation column ambiguous.
    //
    // The predicate is pushed onto `this` - the builder the lazy statement is being compiled
    // for - and NOT onto the captured `relQuery`. Writing to the captured builder made the
    // predicate disappear entirely from any CLONE of this query ( the clone compiled its own
    // sub-builder while the closure kept appending to the original's ), turning the EXISTS
    // into an uncorrelated one that is true for every outer row.
    relQuery.where(
      Lazy.oF(function (this: ISelectQueryBuilder) {
        const q = quoterOf(this);
        this.where(new RawQuery(`${q.quote(alias)}.${q.quote(rel.PrimaryKey)} = ${sourceColumnRef(q, correlationSource(this, builder), tDesc, rel.ForeignKey)}`));
      }),
    );
    markCorrelation(relQuery);

    callback.apply(relQuery);

    return relQuery;
  }
}

@Injectable(ExistsRelationHandler)
export class ManyExistsRelationHandler extends ExistsRelationHandler {
  public get Type(): RelationType {
    return RelationType.Many;
  }

  public apply<R>(builder: WhereBuilder<any>, rel: IRelationDescriptor, _relationName: string, callback?: WhereFunction<R>): ISelectQueryBuilder {
    const tDesc = (builder.Model as unknown as IModelStatic).getModelDescriptor();
    const tableName = rel.TargetModel.getModelDescriptor().TableName;

    // set alias to avoid conflicts in case of multiple relations to same model and to make
    // sure that relation query is correct even if source query has alias
    const alias = existsAlias(builder, tableName);
    const relQuery = rel.TargetModel.query().setAlias(alias).correlateWith(builder);
    relQuery.where(
      Lazy.oF(function (this: ISelectQueryBuilder) {
        const q = quoterOf(this);
        this.where(new RawQuery(`${q.quote(alias)}.${q.quote(rel.ForeignKey)} = ${sourcePKeyRef(q, correlationSource(this, builder), tDesc, rel)}`));
      }),
    );
    markCorrelation(relQuery);

    if (callback) {
      callback.apply(relQuery);
    }

    return relQuery;
  }
}

@Injectable(ExistsRelationHandler)
export class ManyToManyExistsRelationHandler extends ExistsRelationHandler {
  public get Type(): RelationType {
    return RelationType.ManyToMany;
  }

  public apply<R>(builder: WhereBuilder<any>, rel: IRelationDescriptor, _relationName: string, callback?: WhereFunction<R>): ISelectQueryBuilder {
    const tDesc = (builder.Model as unknown as IModelStatic).getModelDescriptor();
    const junctionModel = rel.JunctionModel as unknown as IModelStatic;
    const junctionTableName = junctionModel.getModelDescriptor().TableName;

    const alias = existsAlias(builder, junctionTableName);
    const relQuery = junctionModel.query().setAlias(alias).correlateWith(builder);
    relQuery.where(
      Lazy.oF(function (this: ISelectQueryBuilder) {
        const q = quoterOf(this);
        this.where(new RawQuery(`${q.quote(alias)}.${q.quote(rel.JunctionModelSourceModelFKey_Name!)} = ${sourcePKeyRef(q, correlationSource(this, builder), tDesc, rel)}`));
      }),
    );

    if (callback) {
      const joinTableAlias = nestedTargetAlias(builder, rel);
      relQuery.rightJoin({
        joinModel: rel.TargetModel,
        joinTableForeignKey: rel.ForeignKey,
        sourceTablePrimaryKey: rel.JunctionModelTargetModelFKey_Name,
        callback: joinTableAlias === undefined ? callback : aliasedJoinCallback(joinTableAlias, callback),
        relation: rel,
        ...(joinTableAlias === undefined ? {} : { joinTableAlias }),
      });
    }

    return relQuery;
  }
}
