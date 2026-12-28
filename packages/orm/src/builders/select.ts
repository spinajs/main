import { Injectable, isConstructor } from '@spinajs/di';
import type { Constructor, IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { use } from 'typescript-mix';
import { ColumnMethods, QueryMethod, WhereBoolean, SortOrder } from '../enums.js';
import { SelectQueryCompiler, QueryContext, RelationType, BooleanValueConverter } from '../interfaces.js';
import type { IKeysetPageOptions, IModelDescriptor, IStreamOptions, KeysetPage, RowLockMode, ICompilerOutput, ILimitBuilder, IQueryLimit, ISort, IWhereBuilder, IJoinBuilder, IQueryMiddleware, IWithRecursiveBuilder, ITypedColumnsBuilder, IJoinDescription, IQueryJoin, JoinMiddlewareLists } from '../interfaces.js';
import { ColumnMethodStatement, WhereStatement, WhereQueryStatement, ColumnRawStatement, ColumnConditionStatement, ColumnStatement, JoinStatement } from '../statements.js';
import type { IQueryStatement } from '../statements.js';
import type { Unbox, WhereFunction } from '../types.js';
import type { AggregateValue, ColumnName, ColumnRef, DeclaredColumn, LiteralColumn, Head, MinMaxValue, OrmStrict, PopulateName, PopulatePath, PopulateTree, Project, Rebox, RelationTarget, Reproject, ScopesOf, WithPopulated } from '../typing.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBase } from '../model.js';
import type { IOrmRelation } from '../relations.js';
import { relationOf } from '../relation-registry.js';
import { isNullOrWhitespace } from '@spinajs/util';
import { extractModelDescriptor } from '../descriptor.js';
import { DataException, InvalidCursor, OrmException, StreamNotSupported } from '../exceptions.js';
import { applyKeysetPredicate, assertKeysetNotNull, decodeCursor, keysetColumns, keysetFamilies, keysetOfSorts, keysetPage, keysetValues } from '../keyset.js';
import type { KeysetColumn } from '../keyset.js';
import { sqlDialectOf } from '../sql-dialect.js';
import { hasPk } from '../primary-keys.js';
import { executeRecorded, inMigrationRun } from '../schema-touches.js';
import { ReplicaRouter, wroteInScope } from '../replica-router.js';
import { QueryResultCache } from '../result-cache.js';
import { noteRawSql, trackRawSql } from '../explain/raw-sql.js';
import { loadsForCommittedRead, readRouteOf, withReadRoute } from '../read-route.js';
import { ConnectionState } from '../resilience.js';
import type { IRelationSort } from './internal.js';
import { isRelationGroup, markRelationGroup, runCloneHooks, runMergeHooks } from './internal.js';
import { embeddedIn, selectStatements } from './embedded.js';
import type { BuilderExecution, BuilderState } from '../extensions.js';
import { QueryBuilder } from './base.js';
import { hasExecutionHooks } from './execution-hooks.js';
import { LimitBuilder } from './limit.js';
import { OrderByBuilder } from './order-by.js';
import { ColumnsBuilder } from './columns.js';
import { GroupByBuilder } from './group-by.js';
import { JoinBuilder } from './join.js';
import { WithRecursiveBuilder } from './with-recursive.js';
import { bindScopes } from './scopes.js';
import { WhereBuilder } from './where.js';
import { asExecutionBuild, isExecutionBuild } from '../execution-build.js';

const MERGED_INTO_JOIN: BuilderExecution = { kind: 'merged', into: 'join' };

/** A select builder whose row type changed; the model's query scopes stay on it. */
export type SelectNarrowed<B, T, R> = SelectQueryBuilder<Rebox<T, R>> & ScopesOf<B>;
/** Class counterpart of StrictAliasNarrowed, so a class-typed chain keeps the class (mergeRelations, mergeStatements, ...). */
export type StrictSelectAliasNarrowed<B, T, A extends string, R> = OrmStrict extends true ? (string extends A ? B : unknown extends Unbox<T> ? B : SelectNarrowed<B, T, R>) : B;

export interface SelectQueryBuilder<T> extends ITypedColumnsBuilder<T>, ILimitBuilder<T>, IWhereBuilder<T>, IJoinBuilder, IWithRecursiveBuilder { }

const DEFAULT_STREAM_BATCH = 500;

const isAggregate = (s: IQueryStatement): boolean => 'IsAggregate' in s && s.IsAggregate === true;

function joinedModel(join: IJoinDescription): Constructor<ModelBase> | undefined {
  const target = join.model ?? join.relation?.TargetModel;
  return isConstructor(target) ? target : undefined;
}

/** A statement clone is built from scratch, so the connector, the whereOnJoin() flag and the ORM's marks are copied by hand. */
function cloneInto(s: IQueryStatement, into?: SelectQueryBuilder): IQueryStatement {
  const c = s.clone(into);
  c.Boolean = s.Boolean;
  c.OnJoin = s.OnJoin;
  c.Scope = s.Scope;
  c.RowFilter = s.RowFilter;
  if (isRelationGroup(s)) {
    markRelationGroup(c);
  }
  return c;
}

/** Reads the driver's value of a selectCondition() column as a boolean. */
class BooleanColumnMiddleware implements IQueryMiddleware {
  constructor(
    private readonly alias: string,
    private readonly converter: BooleanValueConverter,
  ) {}

  public afterQuery(data: any): any {
    if (Array.isArray(data)) {
      for (const row of data as unknown[]) {
        if (row !== null && typeof row === 'object' && this.alias in row) {
          const record = row as Record<string, unknown>;
          record[this.alias] = this.converter.fromDB(record[this.alias], row, null);
        }
      }
    }

    return data;
  }
}

/** @spinajs query select */
@Injectable(SelectQueryBuilder)
export class SelectQueryBuilder<T = any> extends QueryBuilder<T> {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SELECT;
  }

  /**
   * column query props
   */
  protected _distinct: boolean;
  protected _rowLock: RowLockMode | undefined;
  protected _columns: IQueryStatement[] = [];

  /**
   * limit query props
   */
  protected _fail: boolean;
  protected _first: boolean;
  protected _limit: IQueryLimit;

  /**
   * order by query props
   */
  protected _sorts: ISort[];
  protected _orderable: string[];

  /**
   * where query props
   */
  protected _statements: IQueryStatement[] = [];

  protected _joinStatements: IQueryStatement[] = [];

  protected _groupStatements: IQueryStatement[] = [];

  protected _cteStatement: IQueryStatement | undefined;

  protected _relations: IOrmRelation[] = [];

  protected _owner: IOrmRelation | undefined;

  /**
   * The outer builder this query is correlated to, set when this query is the sub-select of a
   * correlated EXISTS ( see {@link ExistsRelationHandler} ).
   *
   * The correlation predicate — `<outer alias or table>.<key> = <this query>.<key>` — cannot be
   * frozen into a string when the sub-query is built, because the outer alias is often assigned
   * afterwards ( `populate()` calls `setAlias()` ). It is therefore emitted from a lazy
   * statement that reads the outer alias at COMPILE time, and this field is the link it reads
   * it through.
   *
   * It is a field rather than a closure variable precisely so that `clone()` can REBIND it: a
   * cloned query must correlate against ITSELF, not against the query it was cloned from. A
   * closure could not be rebound, and the clone silently kept pointing at the original — see
   * `ExistsQueryStatement.clone()`.
   */
  protected _correlationSource: IWhereBuilder<any> | undefined;

  public get Statements() {
    return this._statements;
  }

  /**
   * The outer builder this query is correlated to, or `undefined` when it is not a correlated
   * sub-query.
   */
  public get CorrelationSource(): IWhereBuilder<any> | undefined {
    return this._correlationSource;
  }

  /**
   * Marks this query as the correlated sub-select of `builder`.
   *
   * Called both when the sub-query is first built and every time the OWNING query is cloned,
   * so the clone's sub-query correlates to the clone.
   */
  public correlateWith(builder: IWhereBuilder<any> | undefined): this {
    this._correlationSource = builder;
    return this;
  }

  public get Owner(): IOrmRelation | undefined {
    return this._owner;
  }

  // The live relation list, not a copy: an extension that creates a relation (intl-orm's translate) pushes it here.
  public state(): Readonly<BuilderState> {
    return { ...super.state(), relations: this._relations, owner: this._owner };
  }

  @use(WhereBuilder, LimitBuilder, OrderByBuilder, ColumnsBuilder, JoinBuilder, WithRecursiveBuilder, GroupByBuilder)
  this!: this;

  public get IsDistinct() {
    return this._distinct;
  }

  public get RowLock(): RowLockMode | undefined {
    return this._rowLock;
  }

  public forUpdate(): this {
    this._rowLock = 'update';
    return this;
  }

  public forShare(): this {
    this._rowLock = 'share';
    return this;
  }

  public get Relations(): IOrmRelation[] {
    return this._relations;
  }

  /**
   * `applyMiddlewares` is false ONLY for {@link clone}. A clone is not a new query: every
   * statement, column, join and relation it ends up with is copied from the source builder,
   * which already went through `afterQueryCreation`. Running the middlewares again here
   * produced their constraints twice — once on the clone (immediately overwritten by the
   * copy below) and once carried over from the source — so a custom rbac hook fired twice per
   * clone, and any side effect it has ( a lookup, a counter, a registered relation ) happened
   * twice while its query effect was silently discarded.
   *
   * This is not a rare path: `SqlLazyQueryStatement.build()` clones the builder at COMPILE
   * time to evaluate a deferred `Lazy` callback in isolation, so every query carrying a
   * `Lazy` where-statement hit it on every compile.
   */
  constructor(container: IContainer, driver: OrmDriver, model?: Constructor<any>, owner?: IOrmRelation, applyMiddlewares = true, execution?: BuilderExecution) {
    super(container, driver, model);

    this._owner = owner;
    if (execution !== undefined) {
      this._execution = Object.freeze(execution);
    }
    this._distinct = false;

    this._sorts = [];
    this._orderable = [];

    this._first = false;
    this._limit = {
      limit: -1,
      offset: -1,
    };

    this._nonSelect = false;
    this.QueryContext = QueryContext.Select;

    if (applyMiddlewares) {
      this._runCreationHooks();
    }
  }

  public async asRaw<T>(): Promise<T> {
    this._asRaw = true;
    return (await this) as any;
  }

  public setAlias(alias?: string) {

    // isNullOrWhitespace is not a type predicate; a false result guarantees a non-blank string
    const resolvedAlias: string = isNullOrWhitespace(alias) ? `${this._driver.Options.AliasSeparator}${this._table}${this._driver.Options.AliasSeparator}` : (alias as string);

    const previous = this._tableAlias;
    this._tableAlias = resolvedAlias;

    // A merged column under another builder's alias (a belongs-to populate, a join callback) names that table, not ours.
    this._columns.filter((c) => !this.isMerged(c) || isNullOrWhitespace(c.TableAlias) || c.TableAlias === previous).forEach((c) => (c.TableAlias = resolvedAlias));
    this._joinStatements.forEach((c) => (c.TableAlias = resolvedAlias));
    this._statements.forEach((c) => (c.TableAlias = resolvedAlias));

    return this;
  }

  protected _onPrimary = false;

  /** Set by the keyset fallback stream on every page, so one stream never changes replica between pages. */
  protected _pinnedDriver?: OrmDriver;

  /** The connection the last execution read; the relation loads of its rows read the same one. */
  protected _readDriver?: OrmDriver;

  // State of one execution, not of the builder: clone() must not copy it.
  private _executionCompile: { readonly compiled: ICompilerOutput; readonly rawSql: boolean } | undefined;

  public onPrimary(): this {
    this._onPrimary = true;
    return this;
  }

  /** A raw `driver.select()` names its connection, so only model selects are routed, and never during a migration. */
  protected executionDriver(): OrmDriver {
    if (this._pinnedDriver) {
      return this._pinnedDriver;
    }

    if (this._onPrimary || this._rowLock !== undefined || this._model === undefined || inMigrationRun()) {
      return this._driver;
    }

    return this._ownerRead() ?? this._container.get<ReplicaRouter>(ReplicaRouter)?.pick(this._driver, this) ?? this._driver;
  }

  /**
   * The connection the rows whose relations are loading came from. The router decides instead where it would answer
   * the primary (a transaction, a write in the read-your-writes scope) and once that connection is no longer healthy.
   */
  private _ownerRead(): OrmDriver | undefined {
    const read = readRouteOf(this._driver);
    if (read === undefined || read === this._driver) {
      return read;
    }

    const routed = this._driver.Transactions.InScope === undefined && !wroteInScope(this._driver) && read.Lifecycle.State === ConnectionState.Connected;
    return routed ? read : undefined;
  }

  /**
   * None for a stream page, a select of a migration step, a select inside a transaction (it may read the transaction's
   * own uncommitted writes), and a select whose caller needs the committed rows: it asked for the primary or locks rows
   * before it ran (the write capture's key read, a read of its own write), or it loads the relations of a select that did.
   */
  protected resultCache(): QueryResultCache | undefined {
    const cache = this._container.get<QueryResultCache>(QueryResultCache) ?? undefined;
    if (cache === undefined || this._pinnedDriver !== undefined || inMigrationRun() || this._driver.Transactions.InScope !== undefined) {
      return undefined;
    }

    if (this._readsCommittedRows() || loadsForCommittedRead(this._driver)) {
      return undefined;
    }

    return cache;
  }

  /** Up to the select whose populate() created this one, also past the query of a to-one populate, which never runs. */
  private _readsCommittedRows(): boolean {
    return this._onPrimary || this._rowLock !== undefined || (this._populatedFrom()?._readsCommittedRows() ?? false);
  }

  // populatedFrom() of populated-from.ts, which imports this module and so cannot be imported here
  private _populatedFrom(): SelectQueryBuilder | undefined {
    const source = this._owner?.SourceQuery;
    return source instanceof SelectQueryBuilder ? source : undefined;
  }

  /** `Builder` calls this between the before and the after hooks, so a hit replaces only the driver round trip. */
  protected async _executeOnDriver(): Promise<T> {
    const cache = this.resultCache();
    if (cache === undefined) {
      return this._readWithFailover();
    }

    // The compile of this execution, tracked and marked like the driver's own, which it replaces.
    const [compiled, rawSql] = trackRawSql(() => asExecutionBuild(() => this.toDB()));
    this._executionCompile = { compiled, rawSql };
    try {
      const answer = await cache.lookup(this, compiled);
      if (Array.isArray(answer)) {
        return answer as T;
      }

      const rows = await this._readWithFailover();
      if (answer !== undefined && Array.isArray(rows)) {
        await answer.store(rows);
      }

      return rows;
    } finally {
      this._executionCompile = undefined;
      // The flag was unset, or lookup would not have run: an onPrimary() of lookup chose this execution's connection
      // only, and the populates of these rows and a later clone must not take it for the caller's.
      this._onPrimary = false;
    }
  }

  private async _readWithFailover(): Promise<T> {
    const driver = this.executionDriver();
    this._readDriver = driver;
    try {
      return (await driver.execute(this)) as T;
    } catch (err) {
      const fallback = this._failoverFrom(driver);
      if (fallback === undefined) {
        throw err;
      }

      this._readDriver = fallback;
      return (await fallback.execute(this)) as T;
    }
  }

  /**
   * Only a replica that was closed or that its driver gave up on: withReconnect leaves it Disconnected when its
   * reconnect attempts ran out. A statement the replica refused does not change the state and is not run again, also on
   * a Degraded replica (the health check's verdict, not this statement's). A stream page stays on the connection it
   * pinned.
   */
  private _failoverFrom(failed: OrmDriver): OrmDriver | undefined {
    if (failed === this._driver || this._pinnedDriver !== undefined || failed.Lifecycle.State !== ConnectionState.Disconnected) {
      return undefined;
    }

    // the router, not the read route: a relation load routed to the lost replica must leave it too
    const next = this._container.get<ReplicaRouter>(ReplicaRouter)?.pick(this._driver, this) ?? this._driver;
    return next === failed ? undefined : next;
  }

  // The relation middlewares run their selects inside this scope (afterHydration), so they read where the rows came from.
  protected _materialize(result: T): Promise<T> {
    const read = this._readDriver;
    return read === undefined ? super._materialize(result) : withReadRoute(this._driver, read, () => super._materialize(result), this._readsCommittedRows());
  }

  /**
   * `owner` is passed by a relation that is copied together with its query: the copy of the relation owns the clone.
   * @spinajs copy
   */
  public clone(owner: IOrmRelation | undefined = this._owner): this {
    // Middlewares are deliberately NOT run for the clone — see the constructor's note.
    // Through the container, like every other select builder: a subclass registered for SelectQueryBuilder survives a clone.
    const builder = this._container.resolve<SelectQueryBuilder<T>>('SelectQueryBuilder', [this._driver, this._model, owner, false, this._execution]);

    bindScopes(builder, this.QueryScopes);

    // Table, alias and correlation are restored BEFORE the statements are cloned. Statements
    // rebind to `builder` and several of them read these during their own clone.
    builder._table = this._table;
    builder._tableAlias = this._tableAlias;
    builder._correlationSource = this._correlationSource;

    const copy = (s: IQueryStatement) => {
      const merged = this.isMerged(s);
      const c = cloneInto(s, merged ? undefined : builder);
      if (merged) {
        c.MergedInto = builder;
      }
      return c;
    };

    builder._joinStatements = this._joinStatements.map(copy);
    const joined = this._joinedColumnCopies(builder._joinStatements);
    builder._columns = this._columns.map((s) => {
      const c = joined.get(s);
      if (c && this.isMerged(s)) {
        c.MergedInto = builder;
      }
      return c ?? copy(s);
    });
    builder._statements = this._statements.map(copy);
    builder._groupStatements = this._groupStatements.map(copy);

    builder._relations = this._relations.map((r) => r.cloneFor?.(builder, owner) ?? r);

    /**
     * ------------------------------------------------------------------
     */

    builder._limit = { ...this._limit };
    builder._sorts = this._sorts.map((s) => ({ ...s }));
    builder._orderable = [...this._orderable];
    builder._distinct = this._distinct;
    builder._rowLock = this._rowLock;
    builder._cteStatement = this._cteStatement ? this._cteStatement.clone(builder) : undefined;
    builder._first = this._first;
    builder._nonSelect = this._nonSelect;
    builder._queryMiddlewares = [...this._queryMiddlewares];
    builder._attachedQueryMiddlewares = [...this._attachedQueryMiddlewares];
    builder._registeredFor = this._registeredFor;
    builder.Context = { ...this.Context };
    builder._database = this._database;
    builder._onPrimary = this._onPrimary;

    this._carryPrepared(builder);
    runCloneHooks(this, builder);

    return builder as any;
  }

  /**
   * A join shares the columns its builder selected with this query, and its build() stamps the join alias on them.
   * The clone takes them from the copy of that builder, so they follow the copy of the join, not the source's.
   */
  private _joinedColumnCopies(copies: IQueryStatement[]): Map<IQueryStatement, IQueryStatement> {
    const joined = new Map<IQueryStatement, IQueryStatement>();
    this._joinStatements.forEach((s, i) => {
      const copy = copies[i];
      if (s instanceof JoinStatement && copy instanceof JoinStatement) {
        s.columnCopiesIn(copy).forEach((to, from) => joined.set(from, to));
      }
    });
    return joined;
  }

  protected _getRelationInstance(relation: string) {

    // TODO: do not use toLocaleLowerCase for comparison, relations should be case sensitive
    // leave it now for backward compatibility
    let relInstance: IOrmRelation | undefined = this._relations.find((r) => r.Name.toLocaleLowerCase() === relation.toLocaleLowerCase());

    if (!relInstance) {
      const descriptor = extractModelDescriptor(this._model);
      let rDescriptor = null;
      for (const [key, value] of descriptor!.Relations) {

        // TODO: do not use toLocaleLowerCase for comparison, relations should be case sensitive
        // leave it now for backward compatibility
        if (key.toLowerCase() === relation.toLowerCase().trim()) {
          rDescriptor = value;
          break;
        }
      }

      if (!rDescriptor) {
        throw new InvalidArgument(`Relation ${relation} not exists in model ${this._model?.constructor.name}`);
      }

      if (rDescriptor.Recursive) {
        relInstance = this._container.resolve<IOrmRelation>(relationOf('recursive'), [this, rDescriptor, this._owner]);
      } else {
        switch (rDescriptor.Type) {
          case RelationType.One:
            // if parent relation is one to many we dont set parent relation
            // couse its new query to not mess with column aliases and hydrator
            relInstance = this._container.resolve<IOrmRelation>(relationOf(RelationType.One), [this, rDescriptor, this._owner instanceof relationOf(RelationType.Many) ? null : this._owner]);
            break;
          case RelationType.Query:
          case RelationType.Virtual:
          case RelationType.Many:
            relInstance = this._container.resolve<IOrmRelation>(relationOf(rDescriptor.Type), [this, rDescriptor, this._owner]);
            break;
          case RelationType.ManyToMany:
            relInstance = this._container.resolve<IOrmRelation>(relationOf(RelationType.ManyToMany), [this, rDescriptor, null]);
            break;
        }
      }
      if (relInstance) {
        this._relations.push(relInstance);
      }
    }

    return relInstance;
  }

  // A nullish relation is a no-op, so routes with an optional `include` param
  // can pass it straight through.
  public populate<P extends PopulatePath<Unbox<T>>>(relation: P, callback?: (this: SelectQueryBuilder<RelationTarget<Unbox<T>, Head<P>>[]>, relation: IOrmRelation) => void): SelectNarrowed<this, T, WithPopulated<Unbox<T>, P>>;
  public populate<_R = this>(relation: Constructor<ModelBase>): this;
  public populate<R = this>(relation?: PopulateName<Unbox<T>> | PopulateName<Unbox<T>>[] | null, callback?: (this: SelectQueryBuilder<R>, relation: IOrmRelation) => void): this;
  public populate<R = this>(relation: PopulateTree<Unbox<T>>, callback?: (this: SelectQueryBuilder<R>, relation: IOrmRelation) => void): this;
  public populate(relation?: string | string[] | Constructor<ModelBase> | {} | null, callback?: (this: any, relation: IOrmRelation) => void): any {

    if (!relation) {
      return this;
    }

    if (isConstructor(relation)) {
      const descriptor = extractModelDescriptor(this._model);
      const relations = descriptor!.Relations;
      const rel = relations.values().find((r) => r.TargetModel === (relation as Constructor<ModelBase>));

      if (!rel) {
        throw new InvalidArgument(`Cannot find relation for model ${(relation as Constructor<ModelBase>).name} in model ${this._model ? this._model.name : 'undefined'}`);
      }

      return this.populate(rel.Name, callback);
    }

    if (Array.isArray(relation)) {
      relation.forEach((x) => this.populate(x, callback));
      return this;
    }

    if (typeof relation === 'object') {
      for (const i in (relation as any)) {
        this.populate(i, () => {
          // TODO: remove cast, linter thinks relation is null ???
          if (typeof (relation as any)[i] !== null) this.populate((relation as any)[i]);
        });
      }

      return this;
    }

    // if relation is in path format eg. posts.comments.user
    // we populate root relation and then call populate on next nested relation
    if (typeof relation === 'string' && relation.includes('.')) {
      const r = relation.slice(0, relation.indexOf('.'));
      this.populate(r, function () {
        this.populate(relation.slice(relation.indexOf('.') + 1), callback);
      });

      return this;
    }

    // Everything that is not a string was handled above (constructor / array /
    // object), so the remaining value is a plain relation name.
    this._getRelationInstance(relation as string).execute(callback);

    return this;
  }

  public mergeBuilder(builder: SelectQueryBuilder, includeStatements = true) {
    // A CTE never crosses a merge: its statement compiles the builder that created it, so adopting it would walk the merged table.
    if (builder._cteStatement) {
      // A join's builder has a model but no FROM.
      throw new NotSupported(`withRecursive() is not supported in a belongs-to populate or a join callback: the recursive query of ${builder.Table ?? extractModelDescriptor(builder.Model)?.TableName} cannot be merged into the query of ${this.Table}; run it on its own`);
    }

    // First, so that a hook which refuses the merge leaves this builder as it was.
    runMergeHooks(builder, this);
    this._markMerged(builder._columns);
    this._columns = this._columns.concat(builder._columns);
    this._distinct = this._distinct || builder._distinct;
    // Fold the merged builder's sorts into this query's sorts (multi-column
    // ORDER BY). If the merged builder has no sorts, this keeps our own.
    // Stamped with the merged builder's alias: a belongsTo relation rides in the parent FROM as a
    // LEFT JOIN, so its bare column name would resolve against the parent table ( or be ambiguous ).
    // A sort answering a `Relation.column` slot of ours replaces that slot, the rest is appended.
    builder.validateSorts();
    const merged: IRelationSort[] = builder._sorts.map((s) => ({ ...s, tableAlias: s.tableAlias ?? builder._tableAlias }));
    const slots = new Set((this._sorts as IRelationSort[]).map((s) => s.awaits).filter(Boolean));
    this._sorts = (this._sorts as IRelationSort[])
      .flatMap((s) => {
        const answers = s.awaits ? merged.filter((m) => m.fills === s.awaits) : [];
        return answers.length ? answers.map((m) => ({ ...m, fills: s.fills })) : [s];
      })
      .concat(merged.filter((m) => !m.fills || !slots.has(m.fills)));
    // `includeStatements: false` is used by JoinStatement so that a join
    // callback's WHERE conditions are NOT folded into the main query's WHERE
    // (which silently turns a LEFT JOIN into an inner filter). The join emits
    // those conditions in its own ON clause instead. Columns/sort are still
    // merged so join-callback selects (e.g. extra joined columns) keep working.
    if (includeStatements) {
      this.mergeStatements(builder);
    }
  }

  public mergeRelations(builder: SelectQueryBuilder) {
    this._relations = this._relations.concat(builder._relations);
    // result-only middlewares follow the merge; an attached execution middleware stays with its builder
    for (const middleware of builder._attachedQueryMiddlewares) {
      if (!hasExecutionHooks(middleware)) {
        this.attachMiddleware(middleware);
      }
    }
  }

  public mergeStatements(builder: SelectQueryBuilder, callback?: (statement: IQueryStatement) => boolean) {
    const stms = callback ? builder._statements.filter(callback) : builder._statements;
    // A join names its source by its builder's alias. An unaliased builder's FROM is gone after the merge, so its joins and
    // conditions become this query's own: bound to this query, they read its alias at compile time, also after setAlias().
    if (builder._joinStatements.length > 0 && !builder.TableAlias) {
      const joins = builder._joinStatements.map((s) => cloneInto(s, this));
      // the columns a join callback selected, already taken over by mergeBuilder(), belong to the join copies now
      const joined = builder._joinedColumnCopies(joins);
      const own = new Set(builder._columns);
      const rebound = (c: IQueryStatement) => {
        const copy = cloneInto(c, this);
        copy.TableAlias = this.TableAlias;
        return copy;
      };
      this._columns = this._columns.map((c) => joined.get(c) ?? (own.has(c) ? rebound(c) : c));
      this._joinStatements = this._joinStatements.concat(joins);
      this._statements = this._statements.concat(stms.map((s) => cloneInto(s, this)));
      return;
    }
    // after the filter: the callback reads builder's own marks, which this overwrites
    this._markMerged(builder._joinStatements);
    this._markMerged(stms);
    this._joinStatements = this._joinStatements.concat(builder._joinStatements);
    this._statements = this._statements.concat(stms);
  }

  /**
   * Like {@link mergeStatements}, but the WHERE statements `filter` keeps arrive as one AND group, so an
   * `orWhere()` among them cannot widen this query past its own conditions. Aggregate statements, which a WHERE
   * group would drop, and the groups `builder` took over from its nested relations stay flat beside it. The group is
   * marked as a condition the ORM added, so an `orWhere()` of this query cannot capture it either.
   */
  public mergeStatementsAsGroup(builder: SelectQueryBuilder, filter: (statement: IQueryStatement) => boolean) {
    const grouped = builder._statements.filter((s) => filter(s) && builder._ownsCondition(s));
    if (grouped.length > 0) {
      const group = new WhereBuilder<T>(builder as unknown as WhereBuilder<T>).adopt(grouped);
      const statement = this._container.resolve<WhereQueryStatement>(WhereQueryStatement, [group, false]);
      statement.Scope = true;
      this._markMerged([statement]);
      markRelationGroup(statement);
      this._statements.push(statement);
    }

    this.mergeStatements(builder, (s) => filter(s) && !builder._ownsCondition(s));
  }

  /**
   * Whether `statement` goes into this builder's group when another query merges it as one: not an aggregate, which
   * HAVING reads at the top level only, and not the AND group a nested relation merged in, which an `orWhere()` of
   * this builder would capture inside the group (`a OR b AND ( nested )`).
   */
  private _ownsCondition(statement: IQueryStatement): boolean {
    if ('IsAggregate' in statement && statement.IsAggregate === true) {
      return false;
    }

    return !(this.isMerged(statement) && WhereQueryStatement.isGroup(statement) && statement.Boolean === WhereBoolean.AND);
  }

  /**
   * Wraps the WHERE statements this query has so far into one AND group, so that an OR among them cannot widen a
   * condition added afterwards. HAVING statements, which a WHERE group would drop, the groups of nested relations and
   * statements marked `RowFilter` stay beside the group: `( a OR b ) AND ( nested )`, not `( a OR b AND ( nested ) )`.
   * So do the ORM's own conditions, which compile ANDed anyway. A marked statement and the soft-delete and archive
   * filters must stay top-level, where the recursive member of a CTE looks for them.
   */
  public groupWhere(): this {
    const staysBeside = (s: IQueryStatement) => isAggregate(s) || isRelationGroup(s) || s.Scope === true || s.RowFilter === true;
    const conditions = this._statements.filter((s) => !staysBeside(s));
    if (conditions.length === 0) {
      return this;
    }

    const beside = this._statements.filter(staysBeside);
    this._statements = [];
    // adopted, not rebound: a recursive CTE clones this query again, and a moved Lazy must keep its own context
    this.where(function () {
      (this as WhereBuilder<unknown>).adopt(conditions);
    });
    this._statements.push(...beside);

    return this;
  }

  /**
   * The ON conditions the query middlewares require of `join`, a table this select joins. The join statement asks each
   * time the SQL is built and nothing is kept, so a clone or a stream page never reads another run's answer.
   */
  public joinConditions(join: IJoinDescription, lists: JoinMiddlewareLists = new Map()): IQueryStatement[] {
    let conditions: SelectQueryBuilder | undefined;
    const target: IQueryJoin = {
      ...join,
      query: this,
      executing: isExecutionBuild(),
      on: (condition) => {
        conditions ??= this._joinConditionBuilder(join);
        conditions.where(condition);
      },
    };

    for (const middleware of this._joinMiddlewares(join, lists)) {
      middleware.onJoin?.(target);
    }

    return conditions?.Statements ?? [];
  }

  /** The middlewares registered for the joined table and those attached to this select, resolved once per build. */
  private _joinMiddlewares(join: IJoinDescription, lists: JoinMiddlewareLists): readonly IQueryMiddleware[] {
    const model = joinedModel(join);
    let byTable = lists.get(model);
    if (byTable === undefined) {
      byTable = new Map();
      lists.set(model, byTable);
    }

    let list = byTable.get(join.table);
    if (list === undefined) {
      list = this._middlewaresFor({ model, table: join.table, method: QueryMethod.SELECT });
      byTable.set(join.table, list);
    }
    return list;
  }

  // Made without afterQueryCreation: it only holds conditions, and a middleware must not treat it as a query.
  private _joinConditionBuilder(join: IJoinDescription): SelectQueryBuilder {
    const builder = this._container.resolve<SelectQueryBuilder>('SelectQueryBuilder', [this._driver, joinedModel(join), undefined, false, MERGED_INTO_JOIN]);
    builder.setTable(join.table, join.alias);
    return builder;
  }

  private _markMerged(statements: IQueryStatement[]) {
    for (const s of statements) s.MergedInto = this;
  }

  /** Whether `statement` came from another builder through `mergeBuilder()`, `mergeStatements()` or `mergeStatementsAsGroup()` (a populated to-one relation). */
  public isMerged(statement: IQueryStatement): boolean {
    return statement.MergedInto === this;
  }

  /**
   * Includes soft-deleted rows in the result set by removing the default
   * `DeletedAt IS NULL` filter that createQuery or a relation query adds for @SoftDelete models.
   * A `whereNull(DeletedAt)` the query added itself is a condition of its own and stays.
   */
  public withDeleted(): this {
    return this._withoutScope(extractModelDescriptor(this._model)?.SoftDelete?.DeletedAt);
  }

  /**
   * Includes archived rows in the result set by removing the default `ArchivedAt IS NULL`
   * filter that createQuery or a relation query adds for @Archived models. Mirror of {@link withDeleted}.
   */
  public withArchived(): this {
    return this._withoutScope(extractModelDescriptor(this._model)?.Archived?.ArchivedAt);
  }

  private _withoutScope(column: string | undefined): this {
    if (column) {
      this._statements = this._statements.filter((s) => !(s.Scope === true && s instanceof WhereStatement && s.Column === column));
    }

    return this;
  }

  public min<C extends ColumnName<Unbox<T>>, A extends string>(column: C, as: A): StrictSelectAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, MinMaxValue<Unbox<T>, C> | null>>>;
  public min(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  public min<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  public min(column: string, as?: string): this {
    this._columns.push(this._container.resolve<ColumnMethodStatement>(ColumnMethodStatement, [column, ColumnMethods.MIN, as, this._tableAlias]));
    return this;
  }

  public max<C extends ColumnName<Unbox<T>>, A extends string>(column: C, as: A): StrictSelectAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, MinMaxValue<Unbox<T>, C> | null>>>;
  public max(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  public max<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  public max(column: string, as?: string): this {
    this._columns.push(this._container.resolve<ColumnMethodStatement>(ColumnMethodStatement, [column, ColumnMethods.MAX, as, this._tableAlias]));
    return this;
  }

  public count<A extends string = 'count', C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column?: LiteralColumn<Unbox<T>, C>, as?: A): StrictSelectAliasNarrowed<this, T, A, Reproject<Unbox<T>, Record<A, AggregateValue>>>;
  public count(column?: string, as?: string) {
    const c = column ?? '*';
    const a = as ?? 'count';

    this._joinBelongsToForCount();
    this.clearColumns();

    this._columns.push(this._container.resolve<ColumnMethodStatement>(ColumnMethodStatement, [c, ColumnMethods.COUNT, a, this._tableAlias]));

    return this;
  }

  /**
   * A belongs-to populate is a LEFT JOIN whose callback conditions narrow the owner rows, so a count keeps it. The
   * other relations load in selects of their own and are dropped, as are what a compile adds besides the join and the
   * conditions: columns (cleared by the caller), sorts, DISTINCT, the CTE and the hydration middlewares.
   */
  private _joinBelongsToForCount(): void {
    const belongsTo = relationOf(RelationType.One);
    const joined = this._relations.filter((r) => r instanceof belongsTo);
    const kept = { all: this._queryMiddlewares, attached: this._attachedQueryMiddlewares, sorts: this._sorts, distinct: this._distinct, cte: this._cteStatement };

    this._relations = [];
    for (const relation of joined) {
      relation.compile();
    }

    this._queryMiddlewares = kept.all;
    this._attachedQueryMiddlewares = kept.attached;
    this._sorts = kept.sorts;
    this._distinct = kept.distinct;
    this._cteStatement = kept.cte;
  }

  public selectCount(column?: DeclaredColumn<Unbox<T>>, as?: string): Promise<number>;
  public selectCount<C extends ColumnRef<Unbox<T>>>(column?: LiteralColumn<Unbox<T>, C>, as?: string): Promise<number>;
  public selectCount(column?: string, as?: string) {
    // Refused before count() changes the query, which the statement it is attached to still compiles.
    const refused = this._attachedRefusal();
    if (refused !== undefined) return Promise.reject(refused);
    const a = as ?? 'count';

    // postgres returns COUNT(*) as a bigint string
    return this.count(column, as).takeFirst()
      .asRaw<{ [key: string]: number | string }>()
      .then((x) => Number(x?.[a] ?? 0));
  }

  public sum<A extends string, C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as: A): StrictSelectAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, AggregateValue | null>>>;
  public sum(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  public sum<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  public sum(column: string, as?: string): this {
    this._columns.push(this._container.resolve<ColumnMethodStatement>(ColumnMethodStatement, [column, ColumnMethods.SUM, as, this._tableAlias]));
    return this;
  }

  public avg<A extends string, C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as: A): StrictSelectAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, AggregateValue | null>>>;
  public avg(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  public avg<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  public avg(column: string, as?: string): this {
    this._columns.push(this._container.resolve<ColumnMethodStatement>(ColumnMethodStatement, [column, ColumnMethods.AVG, as, this._tableAlias]));
    return this;
  }

  /**
   * Selects `condition` as the column `alias`. Rows read through the builder hold a boolean on every
   * driver (its BooleanValueConverter); `asRaw()` keeps the driver's 1 / 0.
   */
  public selectCondition(alias: string, condition: WhereFunction<T>): this {
    const builder = new WhereBuilder<T>(this as unknown as WhereBuilder<T>);
    condition.call(builder);
    this._columns.push(this._container.resolve<ColumnConditionStatement>(ColumnConditionStatement, [builder, alias]));
    this.attachMiddleware(new BooleanColumnMiddleware(alias, this._container.resolve<BooleanValueConverter>(BooleanValueConverter)));
    return this;
  }

  public distinct() {
    if (this._columns.length === 0 || (this._columns[0] as ColumnStatement).IsWildcard) {
      throw new InvalidOperation('Cannot force DISTINCT on unknown column');
    }

    this._distinct = true;
    return this;
  }

  public toDB(): ICompilerOutput {
    const kept = this._executionCompile;
    if (kept !== undefined) {
      // The driver compiles inside trackRawSql(): it has to hear about raw text although nothing is built again.
      if (kept.rawSql) {
        noteRawSql();
      }
      return kept.compiled;
    }

    this.validateSorts();
    const compiler = this._container.resolve<SelectQueryCompiler>(SelectQueryCompiler, [this]);
    return this._compileStatement(this._correlationSource !== undefined, () => compiler.compile());
  }

  protected async _beforeExecution(query: QueryBuilder, depth = 0, execution: object = {}): Promise<void> {
    const refused = depth === 0 ? this._attachedRefusal() : undefined;
    if (refused !== undefined) throw refused;
    await super._beforeExecution(query, depth, execution);
  }

  // Middlewares treat an attached query as one whose rows reach nobody; run on its own it would return them.
  private _attachedRefusal(): InvalidOperation | undefined {
    return this._correlationSource === undefined ? undefined : new InvalidOperation(`a query on ${this.Table} is attached to another query as a sub-query and cannot run as a statement of its own; run query.clone().correlateWith(undefined) for its own rows, or clone() it before it is attached`);
  }

  protected _embeddedQueries(): QueryBuilder[] {
    return embeddedIn(selectStatements(this));
  }

  /**
   * A sort column usually arrives from a request. Unchecked it reaches the database as an
   * unknown identifier and comes back as a driver error instead of a bad argument.
   * Select aliases stay sortable, and a raw select opts the query out - its aliases are not visible here.
   */
  public validateSorts() {
    const columns = extractModelDescriptor(this._model)?.Columns ?? [];
    const declared = this.getOrderable();
    // A raw select yields identifiers this cannot see, so a query holding one is left alone -
    // unless it declared them itself through `orderable()`, which puts it back under the check.
    if (columns.length === 0 || (declared.length === 0 && this._columns.some((c) => c instanceof ColumnRawStatement))) {
      return;
    }

    const aliases = [...this._columns.map((c) => (c as ColumnStatement).Alias).filter(Boolean), ...declared];
    for (const sort of this.getSorts()) {
      if (sort.tableAlias || aliases.includes(sort.column)) {
        continue;
      }

      if (!columns.some((c) => c.Name === sort.column && !c.Virtual)) {
        throw new InvalidArgument(`Cannot order by ${sort.column}, column does not exist on model ${this._model?.name}`);
      }
    }
  }

  public async all(): Promise<T> {
    return await this.execute();
  }

  public async resultExists(): Promise<boolean> {
    const res = await this.execute();

    if (Array.isArray(res)) {
      return res.length > 0;
    }

    return res !== undefined && res !== null;
  }

  public stream(options: IStreamOptions = {}): AsyncIterable<Unbox<T>> {
    const batchSize = options.batchSize ?? DEFAULT_STREAM_BATCH;
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
      throw new InvalidArgument(`batchSize must be a positive integer, got ${String(batchSize)}`);
    }

    return this._streamRows(batchSize) as AsyncIterable<Unbox<T>>;
  }

  protected async *_streamRows(batchSize: number): AsyncGenerator<unknown> {
    if (this._first) {
      throw new InvalidOperation('stream() cannot follow first() or takeFirst()');
    }

    const driver = this.executionDriver();
    if (this._driver.Transactions.InScope === undefined && !this._wantsTransaction() && (await driver.canStreamNatively())) {
      yield* this._streamFromCursor(driver, batchSize);
      return;
    }

    // a page is a whole statement through executeOnDb: it leaves the connection free between pages and carries the
    // session settings, which a cursor outside a transaction cannot
    yield* this._streamByKeyset(batchSize, driver);
  }

  protected async *_streamFromCursor(driver: OrmDriver, batchSize: number): AsyncGenerator<unknown> {
    this._readDriver = driver;
    await this._beforeExecution(this);

    // recorded like `_run`, so the migration tool's dry run sees the tables a stream reads
    const rows = await executeRecorded(driver, () => this.schemaTouches(), () => Promise.resolve(driver.executeStream(this, { batchSize })));
    let batch: unknown[] = [];

    for await (const row of rows) {
      batch.push(row);
      if (batch.length === batchSize) {
        yield* await this._streamBatch(batch);
        batch = [];
      }
    }

    if (batch.length !== 0) {
      yield* await this._streamBatch(batch);
    }
  }

  private async _streamBatch(rows: unknown[]): Promise<unknown[]> {
    await this._runAfterHooks(this, rows);

    return (await this._materialize(rows as unknown as T)) as unknown as unknown[];
  }

  /** Each page is a clone of this query, run the normal way, past the last row of the page before. */
  protected async *_streamByKeyset(batchSize: number, driver: OrmDriver = this._driver): AsyncGenerator<unknown> {
    const descriptor = extractModelDescriptor(this._model);
    // compiles the relations, which merges a populated relation's order into this one, and fills every page's middlewares
    this.toDB();
    const sorts = this.getSorts();
    this._assertKeysetPageable(sorts, descriptor);

    const columns = keysetColumns(keysetOfSorts(sorts), descriptor);
    assertKeysetNotNull(columns, descriptor);

    let last: unknown[] | undefined;
    // spinajs-orm-ignore ORM102: keyset paging; each page starts after the last key of the page before
    for (;;) {
      const page = this.clone();
      page._pinnedDriver = driver;
      for (const tieBreaker of columns.slice(sorts.length)) {
        page.order(tieBreaker.column, SortOrder.ASC);
      }
      if (last) {
        applyKeysetPredicate(page, columns, last, 'after');
      }
      page.take(batchSize);

      const rows = (await page) as unknown as unknown[];
      yield* rows;

      if (rows.length < batchSize) {
        return;
      }
      last = keysetValues(columns, rows.at(-1));
    }
  }

  private _assertKeysetPageable(sorts: ISort[], descriptor: IModelDescriptor | null | undefined): asserts descriptor is IModelDescriptor {
    if (sorts.length === 0 || !descriptor || !hasPk(descriptor)) {
      throw new StreamNotSupported(`stream() pages by keyset here (driver ${String(this._driver.Options.Driver)} without a cursor, a transaction or session settings), which needs order() on a model with a primary key`);
    }

    const blocker = this._keysetBlocker();
    if (blocker) {
      throw new StreamNotSupported(`stream() pages by keyset here and cannot keep ${blocker}`);
    }
  }

  public async paginate(options: IKeysetPageOptions<Unbox<T>>): Promise<KeysetPage<Unbox<T>>> {
    const refused = this._attachedRefusal();
    if (refused !== undefined) throw refused;
    this._assertPageable(options);

    const descriptor = extractModelDescriptor(this._model) ?? undefined;
    const columns = keysetColumns(options.orderBy, descriptor);
    if (descriptor) {
      assertKeysetNotNull(columns, descriptor);
    }
    const backward = options.before !== undefined;
    const cursor = options.before ?? options.after;
    const side = backward ? 'before' : 'after';

    this._orderByKeyset(columns, backward);
    this._selectKeysetColumns(columns, descriptor);
    let cursorValues: unknown[] | undefined;
    if (cursor !== undefined) {
      const families = keysetFamilies(columns, descriptor, sqlDialectOf(this._driver.constructor as abstract new (...args: never[]) => unknown));
      cursorValues = decodeCursor(columns, cursor, families);
      applyKeysetPredicate(this, columns, cursorValues, side);
    }
    this.take(options.limit + 1);

    let rows: Array<Unbox<T>>;
    try {
      rows = (await this.execute()) as unknown as Array<Unbox<T>>;
    } catch (err) {
      // the family check passes values the column still refuses: a label outside a postgres enum, a NUL in text
      if (cursorValues !== undefined && err instanceof DataException && (await this._cursorRefused(columns, cursorValues, side))) {
        throw new InvalidCursor('cursor value does not fit the column', side, undefined, err);
      }
      throw err;
    }
    return keysetPage(columns, rows, options.limit, { cursor, backward });
  }

  /**
   * Whether the database refuses the keyset predicate on its own. Only then did the cursor carry the refused value:
   * the same data error can come from the query's own conditions or from a relation load.
   */
  private async _cursorRefused(columns: KeysetColumn[], values: unknown[], side: 'after' | 'before'): Promise<boolean> {
    // with the model's row filters: on a database that refuses a value per row, rows the caller may not read must not decide
    const probe = new SelectQueryBuilder<T>(this._container, this._driver, this._model);
    // a row filter can be switched on by a per-query mark (authz-orm's accessible/within, tenancy-orm's acrossTenants)
    probe.Context = { ...this.Context };
    for (const middleware of this._attachedQueryMiddlewares) probe.attachMiddleware(middleware);
    runCloneHooks(this, probe);
    // where the page read, as a stream pins its pages: a lagging replica or the round robin's next one holds other rows
    probe._pinnedDriver = this._readDriver ?? this.executionDriver();
    probe.setTable(this._table);
    if (this._database) {
      probe.database(this._database);
    }
    // createQuery's visibility filters, which this module cannot import
    const descriptor = extractModelDescriptor(this._model);
    for (const hidden of [descriptor?.SoftDelete?.DeletedAt, descriptor?.Archived?.ArchivedAt]) {
      if (hidden && descriptor?.Columns?.some((c) => c.Name === hidden)) {
        probe.whereNull(hidden);
      }
    }
    // not `*`: a column computed at read time can refuse its own row data, which says nothing about the cursor
    probe.select(columns[0].column);
    applyKeysetPredicate(probe, columns, values, side);
    // one row, not none: mysql and mssql evaluate the comparison only against a row
    probe.take(1);

    try {
      await probe.asRaw();
      return false;
    } catch (err) {
      // a middleware's refusal says nothing about the cursor; another database error (an aborted transaction) keeps the page's error
      if (err instanceof OrmException) {
        return err instanceof DataException;
      }
      throw err;
    }
  }

  private _orderByKeyset(columns: KeysetColumn[], backward: boolean): void {
    for (const { column, order } of columns) {
      this.order(column, (order === 'asc') !== backward ? SortOrder.ASC : SortOrder.DESC);
    }

    if ((this._sorts as IRelationSort[]).some((s) => s.tableAlias !== undefined || s.awaits !== undefined)) {
      throw new InvalidArgument('paginate() cannot order by a relation column', 'orderBy');
    }
    const blocker = this._keysetBlocker();
    if (blocker) {
      throw new InvalidOperation(`paginate() cannot keep ${blocker}`);
    }
  }

  /** Cursors are made from the rows, so a select narrowed to some columns gets the order columns added. */
  private _selectKeysetColumns(columns: KeysetColumn[], descriptor: IModelDescriptor | undefined): void {
    const selected = this._columns.filter((c): c is ColumnStatement => c instanceof ColumnStatement);
    if (this._columns.length === 0 || selected.some((c) => c.Column === '*')) {
      return;
    }

    for (const { column } of columns) {
      const described = descriptor?.Columns.some((c) => c.Name === column && !c.Virtual);
      if (described && !selected.some((c) => c.Column === column && !c.Alias)) {
        this.select(column);
      }
    }
  }

  private _assertPageable(options: { limit: number; after?: string; before?: string }): void {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1) {
      throw new InvalidArgument(`limit must be a positive integer, got ${String(options.limit)}`);
    }

    if (options.after !== undefined && options.before !== undefined) {
      throw new InvalidArgument('give either after or before, not both');
    }

    if (this.getSorts().length !== 0 || this._first) {
      throw new InvalidOperation('paginate() sets the order and the limit itself; remove order(), take(), skip() and first() from the query');
    }
  }

  /** Each page is a fresh LIMIT past the last row of the page before, so the rows must be the table's rows in order. */
  private _keysetBlocker(): string | undefined {
    const { limit = -1, offset = -1 } = this._limit;
    if (limit > 0 || offset > 0) {
      return 'take() or skip()';
    }
    if (this._distinct || this._groupStatements.length !== 0 || this._columns.some((c) => c instanceof ColumnMethodStatement)) {
      return 'distinct(), groupBy() or an aggregate column';
    }
    if ((this._sorts as IRelationSort[]).some((s) => s.tableAlias !== undefined || s.awaits !== undefined)) {
      return 'an order by a relation column';
    }
    return undefined;
  }

  /**
   * Overrides the engine rather than `execute()` so that the `takeFirst()` unwrapping
   * happens *inside* the memo. `beforeQueryExecution` is dispatched by `Builder._run()`
   * for every builder type, so it still fires once per builder rather than once per await.
   */
  protected async _run(): Promise<T> {
    const result = await super._run();

    if (this._first && Array.isArray(result)) {
      return (result.length !== 0 ? result[0] : undefined) as T;
    }

    return result;
  }
}

export class SelectQueryBuilderC<T = any> extends SelectQueryBuilder<T> { }
