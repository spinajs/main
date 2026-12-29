import { Container, Inject, NewInstance, DI } from '@spinajs/di';
import type { Class, Constructor, IContainer } from '@spinajs/di';
import { ORM_MODEL_FACTORY } from '../tokens.js';
import { InvalidArgument, InvalidOperation, MethodNotImplemented } from '@spinajs/exceptions';
import type { QueryMethod } from '../enums.js';
import { QueryContext, QueryMiddleware } from '../interfaces.js';
import type { ICompilerOutput, IQueryBuilder, IQueryMiddleware, IBuilder } from '../interfaces.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBase } from '../model.js';
import type { SingleRelation } from '../relation-objects.js';
import { isNullOrWhitespace } from '@spinajs/util';
import { executeRecorded } from '../schema-touches.js';
import type { SchemaTouch } from '../schema-touches.js';
import { markWrite } from '../replica-router.js';
import { bulkHooks, rowHooks, withBulkHooks } from '../model-hook-runner.js';
import type { ModelBulkOperation } from '../model-hooks.js';
import type { BuilderExecution, BuilderState } from '../extensions.js';
import type { BuilderContext } from '../builder-context.js';
import { extractModelDescriptor } from '../descriptor.js';
import type { IQueryTarget } from '../query-target.js';
import type { ExecutedStatement } from '../explain/execution.js';
import { hasExecutionHooks } from './execution-hooks.js';

const OWN: BuilderExecution = Object.freeze({ kind: 'own' });

const MAX_EMBEDDED_DEPTH = 16;

// The statement whose SQL is being built and the execution its before hooks ran for. A compile is synchronous from
// start to end, so one slot is enough.
let compiling: { readonly table: string; readonly preparedFor: object | undefined } | undefined;

/** Stable: Array.prototype.sort keeps the DI order of equal keys. A missing or non-finite order counts as 0. */
function sortQueryMiddlewares(list: IQueryMiddleware[]): IQueryMiddleware[] {
  const key = (m: IQueryMiddleware) => (m.order !== undefined && Number.isFinite(m.order) ? m.order : 0);
  return [...list].sort((a, b) => key(a) - key(b));
}

/**
 * Makes the values a row gave `model` its diff baseline. The target of a populated belongs-to came on the same row
 * ( a LEFT JOIN ) and gets its own, or `save()` would insert it again.
 */
function snapshotRow(model: ModelBase): void {
  model.takeSnapshot();
  for (const name of model.ModelDescriptor?.Relations.keys() ?? []) {
    const relation = Reflect.get(model, name) as SingleRelation<ModelBase> | undefined;
    if (relation?.Populated) {
      if (relation.Value) snapshotRow(relation.Value);
      model.snapshotRelation(name);
    }
  }
}

function isMiddleware(candidate: IQueryMiddleware, wanted: IQueryMiddleware | Class<IQueryMiddleware>): boolean {
  return typeof wanted === 'function' ? candidate instanceof wanted : candidate === wanted;
}

@NewInstance()
@Inject(Container)
export class Builder<T = any> implements IBuilder<T> {
  protected _driver: OrmDriver;
  protected _container: IContainer;
  protected _model?: Constructor<ModelBase>;

  protected _nonSelect: boolean;
  /** The ones `attachMiddleware()` added, in attach order: only these can be removed from one builder. */
  protected _attachedQueryMiddlewares: IQueryMiddleware[] = [];
  /** The target the registered part of `_queryMiddlewares` is resolved for. */
  protected _registeredFor: IQueryTarget;
  private _resolvedMiddlewares: IQueryMiddleware[] | undefined;
  private _runningBeforeHooks = false;

  protected _asRaw: boolean;

  public QueryContext: QueryContext;

  /** What packages keep on this builder, one member each; see `BuilderContext`. */
  public Context: BuilderContext = {};

  /**
   * The statements the driver ran for this builder, added by the driver while `statementRecording()` is on. A query
   * middleware sees the builder, not what the driver compiled from it, and a second compile registers relation
   * middlewares again.
   */
  public Executed?: ExecutedStatement[];

  /** The execution that ran this builder's before hooks; any other execution, of the same statement too, runs them again. */
  protected _preparedFor: object | undefined;

  public get Driver(): OrmDriver {
    return this._driver;
  }

  public get Container(): IContainer {
    return this._container;
  }

  public get Model(): Constructor<ModelBase> | undefined {
    return this._model;
  }

  constructor(container: IContainer, driver: OrmDriver, model?: Constructor<ModelBase>) {
    this._driver = driver;
    this._container = container;
    this._model = model;
    this._nonSelect = true;
    this._asRaw = false;

    this._registeredFor = this.QueryTarget;
  }

  /**
   * The registered and the attached middlewares, in `order`. Resolved on first use: a clone takes its source's list, a
   * builder whose constructor sets its table resolves for that table only, and a join condition builder never reads it.
   */
  protected get _queryMiddlewares(): IQueryMiddleware[] {
    return (this._resolvedMiddlewares ??= this._middlewaresFor(this._registeredFor));
  }

  protected set _queryMiddlewares(list: IQueryMiddleware[]) {
    this._resolvedMiddlewares = list;
  }

  /**
   * The query method of this builder class, undefined for one without (a raw query). A prototype getter, not a field:
   * the base constructor reads it before the subclass constructor runs.
   */
  protected get queryMethod(): QueryMethod | undefined {
    return undefined;
  }

  /** The model, table and query method this builder builds: its registered query middlewares are those registered for it. */
  public get QueryTarget(): IQueryTarget {
    return { model: this._model, table: this._model === undefined ? undefined : extractModelDescriptor(this._model)?.TableName, method: this.queryMethod };
  }

  /** Puts the middlewares registered for `target` in place of those registered for the previous one. */
  protected _retarget(target: IQueryTarget, what: string): void {
    const was = this._registeredFor;
    if (target.model === was.model && target.table === was.table && target.method === was.method) return;

    this._refuseListChange(what);
    this._registeredFor = target;
    this._resolvedMiddlewares = undefined;
  }

  /** The middlewares registered for `target` and those attached to this builder, in `order`. */
  protected _middlewaresFor(target: IQueryTarget): IQueryMiddleware[] {
    const attached = this._attachedQueryMiddlewares;
    const registered = DI.resolve(Array.ofType(QueryMiddleware).for(target)).filter((m) => !attached.includes(m));
    return sortQueryMiddlewares([...registered, ...attached]);
  }

  /**
   * Memoized result of {@link execute}. A builder executes at most once; awaiting
   * it again resolves with the same value instead of re-running the query.
   * Call `clone()` first if you genuinely need a second round-trip.
   */
  protected _executionPromise: Promise<T> | null = null;

  /** Before hooks, the driver call and after hooks: the part `_run()` may put in a transaction. */
  private async _executeWithQueryMiddlewares(): Promise<T> {
    const query = this as unknown as QueryBuilder;

    // Fires for EVERY builder type, not just SELECT. This used to live on
    // `SelectQueryBuilder._run`, so an INSERT/UPDATE/DELETE never reached a
    // `beforeQueryExecution` hook at all — which silently disabled any middleware that
    // needs the finished query (rbac's insert-ownership check is exactly that: the payload
    // does not exist until `values()` has been called, long after construction).
    //
    // Awaited in sequence, not `forEach`ed: a hook that needs a database round-trip to
    // decide — an rbac rule whose ownership lives in another table — could otherwise only
    // return a promise into the void, and the query would execute anyway. For a security
    // check that is the difference between enforcing and pretending to.
    await this._beforeExecution(query);

    if (this._nonSelect) {
      // Before the driver: a statement that fails part way may already have written (a chunked insert has no savepoint).
      this._driver.Transactions.recordWrite(this.writeTargets());
    }

    const result = await executeRecorded(this._driver, () => this.schemaTouches(), () => this._executeOnDriver());
    if (this._nonSelect) {
      markWrite(this._driver);
    }

    await this._runAfterHooks(query, result);

    return result;
  }

  /** Awaits `beforeQueryExecution` of every middleware in order; meanwhile the list is fixed (see `attachMiddleware()`). */
  protected async _runBeforeHooks(query: QueryBuilder): Promise<void> {
    this._runningBeforeHooks = true;
    try {
      for (const middleware of this._queryMiddlewares) {
        await middleware.beforeQueryExecution?.(query);
      }
    } finally {
      this._runningBeforeHooks = false;
    }
  }

  /** Called by the select, insert, update and delete constructors; registered middlewares only. */
  protected _runCreationHooks(): void {
    const query = this as unknown as QueryBuilder;
    this._queryMiddlewares.forEach((m) => m.afterQueryCreation?.(query));
  }

  protected _wantsTransaction(): boolean {
    const query = this as unknown as QueryBuilder;
    return this._queryMiddlewares.some((m) => m.transactional?.(query) === true);
  }

  protected async _runAfterHooks(query: QueryBuilder, result: unknown): Promise<void> {
    for (const middleware of this._queryMiddlewares) {
      await middleware.afterQueryExecution?.(query, result);
    }
  }

  /** The operation a model write statement reports to its bulk hooks; undefined for every other builder. */
  protected bulkOperation(): ModelBulkOperation | undefined {
    return undefined;
  }

  /** The tables this statement changes; the migration runner re-reads the table info of their models only. */
  protected schemaTouches(): SchemaTouch {
    return this.QueryContext === QueryContext.Schema ? 'all' : [];
  }

  /**
   * The before hooks of this builder, then of every select it embeds as a sub-query, depth first. Its own hooks run
   * first: they may attach sub-queries (an access filter does), and the reads some of them make with a copy of this
   * builder's conditions (the write capture's key read) must copy sub-queries that no hook has changed yet.
   */
  protected async _beforeExecution(query: QueryBuilder, depth = 0, execution: object = {}): Promise<void> {
    await this._runBeforeHooks(query);
    this._preparedFor = execution;

    // The list stays fixed while the selects this builder embeds run their hooks: one of them may reach this builder.
    const embeddedQueries = this._embeddedQueries();
    this._runningBeforeHooks = true;
    try {
      for (const embedded of embeddedQueries) {
        if (embedded._preparedFor === execution) {
          continue;
        }
        // A hook that attaches a sub-query to every builder it is given would never end.
        if (depth >= MAX_EMBEDDED_DEPTH) {
          throw new InvalidOperation(`sub-queries nested deeper than ${MAX_EMBEDDED_DEPTH} levels: a query middleware keeps attaching one to the sub-query it is given`);
        }
        await embedded._beforeExecution(embedded, depth + 1, execution);
      }
    } finally {
      this._runningBeforeHooks = false;
    }

    // What an embedded select returns depends on who is asking, so what this statement returns does too.
    const inherited = embeddedQueries.flatMap((embedded) => embedded.Context.principalScopes ?? []);
    if (inherited.length > 0) {
      this.Context.principalScopes = [...new Set([...(this.Context.principalScopes ?? []), ...inherited])];
    }
  }

  /** The selects this builder compiles into its own SQL as sub-queries. A builder with conditions overrides it. */
  protected _embeddedQueries(): QueryBuilder[] {
    return [];
  }

  // Only a copy made while the SQL is built (a member of a recursive CTE) stands for its source. A copy made before
  // that is part of another statement, whose own execution runs its hooks.
  protected _carryPrepared(copy: Builder): void {
    if (compiling !== undefined) {
      copy._preparedFor = this._preparedFor;
    }
  }

  /** What a write of this builder changed, for the written tables of the transaction in scope. */
  protected writeTargets(): SchemaTouch {
    return this.QueryContext === QueryContext.Schema ? this.schemaTouches() : 'all';
  }

  /** The connection one execution runs on. A model select may read a replica; everything else runs on the builder's own. */
  protected executionDriver(): OrmDriver {
    return this._driver;
  }

  /** The driver round trip of one execution; a builder that needs several statements overrides it. */
  protected _executeOnDriver(): Promise<T> {
    return this.executionDriver().execute(this) as Promise<T>;
  }

  /**
   * The execution engine. Sends the compiled query to the driver, applies the
   * result middlewares, hydrates models and awaits the post-hydration middlewares.
   *
   * Always *returns* its value — the caller's promise chain is what propagates it.
   * Subclasses override this (not `execute()`) so that their extra work also lands
   * inside the memo.
   */
  protected async _run(): Promise<T> {
    const query = this as unknown as QueryBuilder;
    // Every model write that is not the statement of an instance write: no site binds this.
    const bulk = bulkHooks(query, this.bulkOperation());
    const result = bulk === undefined ? await this._runStatement() : await withBulkHooks(bulk, this._driver, () => this._runStatement());

    return this._materialize(result);
  }

  /** The query middlewares and the driver call, in one transaction when a middleware asks and none is open. */
  private async _runStatement(): Promise<T> {
    // Asked after beforeBulk: a middleware decides on the statement the hooks left.
    const wrap = this._driver.Transactions.Current === undefined && this._wantsTransaction();
    return wrap ? await this._driver.transaction(() => this._executeWithQueryMiddlewares()) : await this._executeWithQueryMiddlewares();
  }

  /** Result middlewares, hydration and post-hydration middlewares over one driver result. `stream()` runs it once per batch. */
  protected async _materialize(result: T): Promise<T> {
    // Read once, after the driver call: compiling the query attaches the relation middlewares, so the list is complete
    // only now. A copy, so nothing reverses or extends the builder's own list mid-flight.
    const middlewares = [...this._queryMiddlewares];
    // Only the ones with the hook: the list holds every middleware registered for this query, and this is asked once per row.
    const creationOrder = middlewares.filter((m) => m.modelCreation !== undefined).reverse();

    if (this._asRaw) {
      return result;
    }

    const transformedResult = result;

    if (transformedResult) {
      middlewares.forEach((m) => {
        if (m.afterQuery) {
          Object.assign(transformedResult, m.afterQuery(transformedResult));
        }
      });
    }

    if (this._model && !this._nonSelect) {
      // TODO: rething this casting
      const models = (transformedResult as unknown as any[]).map((r) => {
        let model: ModelBase | null = null;
        for (const middleware of creationOrder) {
          model = middleware.modelCreation?.(r) ?? null;
          if (model !== null) {
            break;
          }
        }

        if (model === null) {
          model = DI.resolve(ORM_MODEL_FACTORY, [this._model]);
        }

        model.hydrate(r);

        // This is the one point at which the instance's columns hold exactly what the
        // database returned, so it is the diff baseline for `save()`. Relation members
        // are attached later by the afterHydration middlewares below, which record their
        // own member keys into this same snapshot.
        snapshotRow(model);

        return model;
      });

      const hydrating = middlewares.filter((m) => m.afterHydration !== undefined);
      if (hydrating.length > 0) {
        await Promise.all(hydrating.map((m) => m.afterHydration!(models)));
      }

      await rowHooks('load', 'select', this._driver, models)?.after();

      return models as unknown as T;
    }

    return transformedResult;
  }

  /**
   * Executes the query. The single entry point for execution — `then()` delegates here.
   * The underlying work runs exactly once per builder instance; subsequent calls resolve
   * with the memoized result.
   */
  public execute(): Promise<T> {
    if (!this._executionPromise) {
      this._executionPromise = this._run();
    }

    return this._executionPromise;
  }

  then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  public catch<TResult = never>(onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> {
    return this.execute().catch(onrejected);
  }

  public finally(onfinally?: (() => void) | null): Promise<T> {
    return this.execute().finally(onfinally);
  }

  /** The middlewares attached to this builder, in attach order. */
  public get Middlewares(): readonly IQueryMiddleware[] {
    return this._attachedQueryMiddlewares;
  }

  /**
   * Adds a query middleware to this builder only, next to the registered ones and in their `order`; among equal
   * orders it runs after them. Its `afterQueryCreation` is not called: the builder exists already. Adding the same
   * instance again changes nothing. A `clone()` keeps it.
   */
  public attachMiddleware(middleware: IQueryMiddleware<T>): this;
  public attachMiddleware(middleware: IQueryMiddleware): this;
  public attachMiddleware(middleware: IQueryMiddleware): this {
    if (hasExecutionHooks(middleware)) {
      this._refuseListChange('attachMiddleware()');
    }
    if (!this._queryMiddlewares.includes(middleware)) {
      this._queryMiddlewares = sortQueryMiddlewares([...this._queryMiddlewares, middleware]);
      this._attachedQueryMiddlewares = [...this._attachedQueryMiddlewares, middleware];
    }

    return this;
  }

  /**
   * Takes a middleware `attachMiddleware()` added off this builder: that instance, or every attached instance of a
   * class. One that is not on the builder changes nothing. A middleware registered for this query cannot be removed
   * from it: it is what the application relies on for the queries that did not ask (tenant scope, guard).
   */
  public removeMiddleware(middleware: IQueryMiddleware | Class<IQueryMiddleware>): this {
    this._refuseListChange('removeMiddleware()');
    const registered = this._queryMiddlewares.find((m) => isMiddleware(m, middleware) && !this._attachedQueryMiddlewares.includes(m));
    if (registered !== undefined) {
      throw new InvalidOperation(`${registered.constructor.name} is registered for this query and cannot be removed from it; only a middleware added with attachMiddleware() can`);
    }

    this._queryMiddlewares = this._queryMiddlewares.filter((m) => !isMiddleware(m, middleware));
    this._attachedQueryMiddlewares = this._attachedQueryMiddlewares.filter((m) => !isMiddleware(m, middleware));

    return this;
  }

  // One added during the before hooks would get afterQueryExecution without beforeQueryExecution; one removed, the reverse.
  private _refuseListChange(what: string): void {
    if (this._runningBeforeHooks) throw new InvalidOperation(`${what} while the query runs its beforeQueryExecution hooks; change its middlewares before it runs`);
  }

  /** Whether this builder's list holds the middleware (that instance, or an instance of the class), registered or attached. */
  public checkMiddleware(middleware: IQueryMiddleware | Class<IQueryMiddleware>): boolean {
    return this._queryMiddlewares.some((m) => isMiddleware(m, middleware));
  }

  /** The query middlewares of this builder, in `order`: the registered ones and those `attachMiddleware()` added. */
  public get QueryMiddlewares(): readonly IQueryMiddleware[] {
    return this._queryMiddlewares;
  }

  /**
   * Builds query that is ready to use in DB
   */
  public toDB(): ICompilerOutput | ICompilerOutput[] {
    throw new MethodNotImplemented();
  }
}

/**
 * Base class for queires. Implements basic query functionality
 *
 */
@NewInstance()
@Inject(Container)
export class QueryBuilder<T = any> extends Builder<T> implements IQueryBuilder {
  protected _method: QueryMethod | undefined;
  protected _table!: string;
  protected _tableAlias!: string;
  protected _database!: string;

  /** The scope object whose methods are bound to this builder, `undefined` when none is. */
  public readonly QueryScopes: unknown;

  // SelectQueryBuilder's constructor replaces it for a builder that a relation or a join statement folds into another one.
  protected _execution: BuilderExecution = OWN;

  constructor(container: IContainer, driver: OrmDriver, model?: Constructor<ModelBase>) {
    super(container, driver, model);
    this._method = this.queryMethod;
  }

  public get QueryTarget(): IQueryTarget {
    const target = super.QueryTarget;
    return this._table === undefined ? target : { ...target, table: this._table };
  }

  /**
   * Runs `compile`, the SQL of this builder. The outermost builder of a compile is the statement. A select attached to
   * another query (`attached`) that reaches the SQL of a statement whose hooks ran, without its own hooks having run
   * for that execution, was attached while the SQL was being built: no query middleware saw it, so the statement is
   * refused.
   */
  protected _compileStatement<C>(attached: boolean, compile: () => C): C {
    if (compiling !== undefined) {
      const { table, preparedFor } = compiling;
      if (attached && preparedFor !== undefined && this._preparedFor !== preparedFor) {
        throw new InvalidOperation(`a sub-query on ${this.Table} was attached while the SQL was being built (inside a Lazy callback) of a statement on ${table} that executes, so its query middlewares could not run; attach the sub-query before the statement runs`);
      }
      return compile();
    }

    compiling = { table: this.Table, preparedFor: this._preparedFor };
    try {
      return compile();
    } finally {
      compiling = undefined;
    }
  }

  /**
   * SQL table name that query is executed on
   *
   * @example
   * SELECT * FROM `users`
   */
  public get Table() {
    return this._table;
  }

  /**
   * DB table alias
   */
  public get TableAlias() {
    return this._tableAlias;
  }

  /**
   * SQL schema/database name that query is executed on.
   *
   * @example
   * SELECT * FROM `spinejs`.`users` as u
   */
  public get Database() {
    return this._database;
  }

  /**
   * Sets schema to this query.
   *
   * @param database - schema or database name in database
   */
  public database(database: string) {
    this._database = database;
    return this;
  }

  /**
   * Sets table that query is executed on
   *
   * @param table - sql table name
   * @param alias - sql table alias
   *
   * @example
   *
   * this.setTable("user","u")
   *
   */
  public setTable(table: string, alias?: string) {
    if (isNullOrWhitespace(table)) {
      throw new InvalidArgument('table name is empty');
    }

    this._retarget({ ...this.QueryTarget, table }, 'setTable()');
    this._table = table;
    if (alias !== undefined) {
      this.setAlias(alias);
    }

    return this;
  }

  /**
   * Sets table alias for query
   *
   * @param alias - sql table alias
   */
  public setAlias(alias: string) {
    this._tableAlias = alias;

    return this;
  }

  public from(table: string, alias?: string): this {
    return this.setTable(table, alias);
  }

  protected writeTargets(): SchemaTouch {
    if (this.QueryContext === QueryContext.Schema || isNullOrWhitespace(this._table)) {
      return super.writeTargets();
    }

    return [this._table];
  }

  /** What a query extension method may read from the builder. */
  public state(): Readonly<BuilderState> {
    return { model: this._model, relations: [], container: this._container, owner: undefined, connection: this._driver, execution: this._execution };
  }
}
