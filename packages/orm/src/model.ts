import type { ModelData, ModelDataWithRelationData, ModelDataWithRelationDataSearchable, PartialArray, PickRelations, Scoped, ScopedWhereFunction } from './types.js';
import { SortOrder } from './enums.js';
import { MODEL_DESCTRIPTION_SYMBOL } from './symbols.js';
import { ORM_CONNECTION, ORM_MODEL_FACTORY } from './tokens.js';
import { RelationType, InsertBehaviour, ModelToSqlConverter, ObjectToSqlConverter, QueryMiddleware, ServerResponseMapper } from './interfaces.js';
import type { IModelDescriptor, IInsertResult, IUpdateResult, IOrderByBuilder, ISelectQueryBuilder, IWhereBuilder, QueryScope, IModelBase, IColumnDescriptor, IRelationDescriptor, IDehydrateOptions, IFillOptions, ISaveOptions, ISaveResult, ITransactionOptions } from './interfaces.js';
import type { WhereFunction } from './types.js';
import type { LiteralColumn, OrmStrict, WhereCatchAllColumn, WhereColumn, WhereOperator, WhereValue } from './typing.js';
import { RawQuery, UpdateQueryBuilder, TruncateTableQueryBuilder, SelectQueryBuilder, DeleteQueryBuilder, InsertQueryBuilder, createQuery } from './builders.js';
import type { QueryBuilder } from './builders.js';
import type { Op, SqlOperator } from './enums.js';
import { ModelHydrator, ModelInputHydrator } from './hydrators.js';
import { OrmException } from './exceptions.js';
import { StandardModelDehydrator, StandardModelWithRelationsDehydrator } from './dehydrators.js';
import type { Wrap } from './statements.js';
import type { OrmDriver } from './driver.js';
import { SingleRelation } from './relation-objects.js';
import type { Relation } from './relation-objects.js';
import { baselineValue, createSnapshot, snapshotEquals, snapshotValue } from './snapshot.js';
import type { IModelChange, IModelSnapshot } from './snapshot.js';
import { modelWriteHints } from './write-hints.js';
import { UnitOfWork } from './unit-of-work.js';
import { quoterOf } from './quoting.js';
import { registerModelBase } from './model-registry.js';
import { findRelation } from './relation-registry.js';
import { columnToDb, hydratedKey, hydratedValue } from './column-values.js';
import { assertUpdateKey, effectiveForeignKeys, insertValues, missingKeyColumns, updateValues, writeBackRelationKeys } from './relation-keys.js';
import { columnRestore, guardRelationKeys } from './write-guards.js';
import { rowCount, rowHooks, settleUpdate, withRowHooks } from './model-hook-runner.js';
import type { RowHooks } from './model-hook-runner.js';
import { modelDriver } from './model-driver.js';

import { DI, isConstructor, isClass, getInheritedDescriptor } from '@spinajs/di';
import type { IContainer, Constructor, Class } from '@spinajs/di';

import { InvalidArgument } from '@spinajs/exceptions';
import { DateTime } from 'luxon';
import _ from 'lodash';
import { v4 as uuidv4 } from 'uuid';
import { extractModelDescriptor, createDefaultModelDescriptor } from './descriptor.js';
import { assertAssignedKeys, generateClientSideKeys, hasPk, isCompositePk, orderByPk, pkColumns, pkGeneration, pkValueOf, setPkValue, whereAnyPk, wherePk } from './primary-keys.js';
import { bulkVersionColumn, refuseReplace, refuseWriteOfMissingTable, settleVersion, startVersion, startVersionOf, versionLock, whereVersion, withVersion } from './versioning.js';

/**
 *
 * Updates model descriptor
 *
 * @param targetOrForward
 * @param descriptor
 * @returns
 */
export function updateModelDescriptor(targetOrForward: any, callback: (descriptor: IModelDescriptor) => void): void {
  const target = !isConstructor(targetOrForward) && targetOrForward ? targetOrForward() : targetOrForward;

  if (!target) {
    return;
  }

  // Must go through getInheritedDescriptor like every other write of this
  // symbol - it hands back the class's OWN descriptor, so mutating it here
  // cannot leak into the base class ( eg. assigning the driver to a subclass )
  const descriptor = getInheritedDescriptor<IModelDescriptor>(target, MODEL_DESCTRIPTION_SYMBOL, createDefaultModelDescriptor);

  // Name is this class's own, never inherited from the base. Matters when this
  // is the FIRST access for the class: the descriptor is created by collapsing
  // the chain, and the merger keeps the ancestor's non-empty Name over the
  // default '' ( eg. a subclass would be stored under its parent's name )
  descriptor.Name = target.name;

  callback(descriptor);
}

// Orm.resolve() installs the static mixins only on the models registered by then, so a later one keeps these stubs.
function notRegistered(model: { name: string }, method: string): OrmException {
  return new OrmException(`${model.name}.${method}(): the Orm has not installed the model methods of ${model.name}; decorate it with @Model(), import it before DI.resolve(Orm) and await that resolve before the call`);
}

export class ModelBase<M = unknown> implements IModelBase {
  private _container: IContainer;

  /**
   * Diff baseline: a value copy of every persisted column, taken when the row was last read
   * from or written to the database. `null` means the row has never been in the database, which
   * is what classifies it as an INSERT - not the presence of a primary key, because
   * `setDefaults()` pre-fills `uuid`-generated keys (`@Primary({ generated: 'uuid' })`) on construction. Written only by `takeSnapshot()` and
   * `clearSnapshot()`.
   */
  private __snapshot__: IModelSnapshot | null = null;

  /** The value `setDefaults()` gave each column that no `fill()` or `hydrate()` has set since. Read by `defaultedColumns()`. */
  private __defaults__ = new Map<string, unknown>();

  /** Own properties that are no column and that `dehydrate()` adds to its result. A package that puts a value on a row names it here. */
  declare public _alsoOutput?: readonly string[];

  public static readonly _queryScopes: QueryScope;

  /**
   * Gets descriptor for this model. It contains information about relations, orm driver, connection properties,
   * db table attached, column information and others.
   */
  public get ModelDescriptor() {
    return extractModelDescriptor(this.constructor);
  }

  /**
   * Gets di container associated with this model ( via connection object  eg. different drivers have their own implementation of things)
   */
  public get Container() {
    if (!this._container) {
      this._container = this.driver().Container;
    }

    return this._container;
  }

  /**
   * Primary key column names of this model. One element for the common single-column case.
   */
  public get PrimaryKeyName(): string[] {
    return this.ModelDescriptor!.PrimaryKey;
  }

  /**
   * Primary key value: a scalar for a single-column key, a tuple in key order for a composite key.
   */
  public get PrimaryKeyValue() {
    return pkValueOf(this, this.ModelDescriptor!);
  }

  /**
   * Accepts a scalar for a single-column key, and an array in key order or an object keyed by
   * column name for a composite key. Cascades the new value into the members of loaded has-many
   * relations, using the single-column relation key ( relations join on one column pair ).
   */
  public set PrimaryKeyValue(newVal: any) {
    setPkValue(this, this.ModelDescriptor!, newVal);

    // A relation's ForeignKey names ONE column, so it can only carry a single-column key.
    // Cascading a composite parent key into children is not expressible and is skipped.
    if (isCompositePk(this.ModelDescriptor!)) {
      return;
    }

    const scalar: unknown = pkValueOf(this, this.ModelDescriptor!);
    this.ModelDescriptor!.Relations.forEach((r) => {
      if (r.Type === RelationType.Many) {
        const members = Reflect.get(this, r.Name) as ModelBase[] | undefined;
        members?.forEach((member) => Reflect.set(member, r.ForeignKey, scalar));
      }
    });
  }

  /**
   * The diff baseline for this instance, or `null` when it has never been hydrated from
   * the database. Read-only from the outside: mutate it only through `takeSnapshot()`,
   * `snapshotColumn()`, `snapshotRelation()` and `clearSnapshot()`.
   */
  public get Snapshot(): IModelSnapshot | null {
    return this.__snapshot__;
  }

  /**
   * The columns the diff baseline covers: the real, persisted ones.
   *
   * `Virtual` columns are excluded, which is what every other value-handling path already does —
   * `StandardModelToSqlConverter` ( converters.ts ) drops them from every INSERT/UPDATE payload,
   * and the builders skip them when resolving a column statement. A virtual column has no database
   * column behind it, so a baseline for one can never produce a write; snapshotting it is pure cost.
   *
   * It is also the difference between working and throwing. `@Filterable` ( orm-http ) mints a
   * `{ Virtual: true }` column descriptor for ANY decorated property that has no column of its own,
   * RELATION properties included — the documented way to declare `exists` / `n-exists` filters.
   * Reading such a "column" off the model returns a `Relation`, not a column value, and a Many
   * relation is an `Array` subclass, so `snapshotValue` used to hand it to `_.cloneDeep`, which
   * rebuilds an array subclass with `new value.constructor()` and no arguments. The `Relation`
   * constructor then dereferences an undefined descriptor and every SELECT that hydrates the model
   * dies. A relation's baseline is `snapshotRelation()`'s job, and it stores primary keys.
   */
  private snapshotColumns(): IColumnDescriptor[] {
    return (this.ModelDescriptor?.Columns ?? []).filter((c) => !c.Virtual && !c.Ignore);
  }

  /**
   * Captures the current value of every column as the diff baseline, discarding any
   * previous baseline and any relation keys recorded against it.
   *
   * Reads the raw columns, deliberately: a snapshot is taken after an INSERT too, and an INSERT
   * may omit a foreign key on purpose ( a deferred self-reference, whose target had no key yet ).
   * Recording what the relation now holds would claim that key had been written and suppress the
   * follow-up UPDATE that actually writes it. `writeBackRelationKeys()` is what brings a column
   * in line with its relation, and it runs only where the key really was written.
   *
   * Values are copied, never aliased — see `snapshotValue`. An aliased snapshot makes
   * every diff empty and `save()` a silent no-op.
   */
  public takeSnapshot(): void {
    const snapshot = createSnapshot();

    for (const c of this.snapshotColumns()) {
      // A RawQuery was written as SQL: the stored value is unknown until refresh(), and keeping the expression would re-run it on the next write.
      if (Reflect.get(this, c.Name) instanceof RawQuery) {
        Reflect.set(this, c.Name, undefined);
      }
      snapshot.Columns.set(c.Name, snapshotValue((this as any)[c.Name], c.Converter));
    }

    this.__snapshot__ = snapshot;
  }

  /**
   * Records `value` as the baseline of column `name` and keeps the changes of the others. The property is not
   * touched. A no-op when the model has no snapshot.
   */
  public snapshotColumn(name: string, value: unknown): void {
    const column = this.snapshotColumns().find((c) => c.Name === name);
    if (column) {
      this.__snapshot__?.Columns.set(name, snapshotValue(value, column.Converter));
    }
  }

  /**
   * Records the primary keys of the members currently in relation `name` as that
   * relation's baseline. A no-op when the model has no snapshot — an unhydrated model
   * has nothing to diff against and its relations are all "new".
   *
   * @param name - relation property name, as declared on the model descriptor
   */
  public snapshotRelation(name: string): void {
    if (!this.__snapshot__) {
      return;
    }

    const relation = (this as any)[name];

    if (relation === null || relation === undefined) {
      return;
    }

    if (relation instanceof SingleRelation) {
      const value = relation.Value;
      this.__snapshot__.Relations.set(name, value ? [value.PrimaryKeyValue] : []);
      return;
    }

    if (typeof relation[Symbol.iterator] === 'function') {
      const members = [...(relation as Iterable<ModelBase>)];
      this.__snapshot__.Relations.set(
        name,
        members.map((m) => m.PrimaryKeyValue),
      );

      const descriptor = this.ModelDescriptor?.Relations.get(name);
      if (descriptor?.Type === RelationType.ManyToMany) {
        this.__snapshot__.LinkKeys.set(
          name,
          members.map((m) => Reflect.get(m, descriptor.ForeignKey) as unknown),
        );
      }
    }
  }

  /**
   * Discards the diff baseline. After this the model is treated as brand new by `save()`.
   */
  public clearSnapshot(): void {
    this.__snapshot__ = null;
  }

  /**
   * `true` until the row has been in the database: the diff baseline is `null`. This is what
   * classifies the model as an INSERT - not the presence of a primary key, because
   * `setDefaults()` pre-fills `uuid`-generated keys (`@Primary({ generated: 'uuid' })`) on construction.
   */
  public get IsNew(): boolean {
    return this.__snapshot__ === null;
  }

  /**
   * Whether `save()` would write anything: a model that has never been in the database, or one
   * with at least one column ( or re-pointed foreign key ) differing from its baseline.
   *
   * Derived from the snapshot on every read - there is no write observer - so it costs one
   * comparison per column until the first difference. There is deliberately no setter: the only
   * way to make a model clean is to persist it or to re-baseline it with `takeSnapshot()`.
   */
  public get IsDirty(): boolean {
    return this.IsNew || this.diff(true).length > 0;
  }

  /**
   * Every persisted column whose current value differs from the baseline, in descriptor column
   * order, followed by any @BelongsTo foreign key the descriptor declares no column for. On a
   * model with no baseline every column is reported with `OldValue: undefined`.
   *
   * Computed on demand - nothing observes writes - so an in-place mutation of a JSON column is
   * seen exactly like an assignment. Call it once and reuse the result rather than polling it
   * in a loop.
   *
   * Named `changeSet` - not `changes` - because model members and columns share a namespace and
   * `changes` is a real column name in downstream schemas.
   */
  public changeSet(): IModelChange[] {
    return this.diff(false);
  }

  /**
   * The single diff. `stopAtFirst` lets a boolean question return as soon as one change is found.
   *
   * Every foreign key is resolved to ONE effective value before anything is compared, so
   * `IsDirty` and `changeSet()` can never disagree and the short-circuit can never skip a
   * decision the full diff would have made.
   *
   * The rule: a @BelongsTo holding a target decides its foreign key, because that is what
   * `toSql()` writes - the target's join-column value, `Relation.PrimaryKey`, which is the
   * target's own primary key unless `@BelongsTo` names another column. A direct write to the
   * column is therefore overridden and never reaches the database, and the diff has to say so.
   * A relation holding null or undefined decides nothing and the column stands: NULL after a
   * `detach()`, untouched after a `populate()` that found no row.
   */
  private diff(stopAtFirst: boolean): IModelChange[] {
    const columns = this.snapshotColumns();
    const snap = this.__snapshot__?.Columns;
    const out: IModelChange[] = [];

    const effective = effectiveForeignKeys(this);

    for (const c of columns) {
      const current = effective.has(c.Name) ? effective.get(c.Name) : (this as any)[c.Name];
      if (!snap || !snapshotEquals(snap.get(c.Name), current, c.Converter)) {
        out.push({ Column: c.Name, OldValue: baselineValue(snap?.get(c.Name)), NewValue: current });
        if (stopAtFirst) {
          return out;
        }
      }
    }

    // A relation-managed foreign key the descriptor has no column for - the loop above never
    // saw it, and there is no converter to compare it through.
    const declared = new Set(columns.map((c) => c.Name));
    for (const [name, current] of effective) {
      if (declared.has(name)) {
        continue;
      }

      if (!snap || !snapshotEquals(snap.get(name), current)) {
        out.push({ Column: name, OldValue: baselineValue(snap?.get(name)), NewValue: current });
        if (stopAtFirst) {
          return out;
        }
      }
    }

    return out;
  }

  public valueOf() {
    return this.PrimaryKeyValue;
  }

  public driver(): OrmDriver {
    return modelDriver(this.constructor);
  }

  /**
   * Recursivelly takes all relation data and returns as single array
   */
  public getFlattenRelationModels(recursive?: boolean): ModelBase[] {
    const reduceRelations = function (m: ModelBase): ModelBase[] {
      const relations = [...m.ModelDescriptor!.Relations.values()];
      const models = _.flatMap(relations, (r) => {
        if (r.Type === RelationType.Many || r.Type === RelationType.ManyToMany) {
          return (m as any)[r.Name];
        }

        if (((m as any)[r.Name] as SingleRelation<any>).Value) {
          return [(m as any)[r.Name].Value];
        }
      }).filter((x) => x !== undefined);

      if (recursive) {
        return [...models, ..._.flatMap(models, reduceRelations)];
      }

      return models;
    };

    return reduceRelations(this);
  }

  public static getModelDescriptor(): IModelDescriptor {
    throw notRegistered(this, 'getModelDescriptor');
  }

  public static getRelationDescriptor(_relation: string): IRelationDescriptor {
    throw notRegistered(this, 'getRelationDescriptor');
  }

  /**
   * Clears all data in table
   */
  public static truncate() {
    throw notRegistered(this, 'truncate');
  }

  /**
   * Get all data from db
   */
  public static all<T extends typeof ModelBase>(this: T, _page?: number, _perPage?: number): SelectQueryBuilder<Array<InstanceType<T>>> {
    throw notRegistered(this, 'all');
  }

  /**
   * Inserts data to DB.
   *
   * @param _data - data to insert
   */
  public static insert<T extends typeof ModelBase>(this: T, _data: InstanceType<T> | Partial<InstanceType<T>> | PickRelations<T> | Array<InstanceType<T>> | Array<Partial<InstanceType<T>>>, _insertBehaviour: InsertBehaviour = InsertBehaviour.None): Promise<IUpdateResult> {
    throw notRegistered(this, 'insert');
  }

  /**
   * Search entities in db
   *
   * @param column - column to search or function
   * @param operator - boolean operator
   * @param value - value to compare
   */
  public static where<T extends typeof ModelBase>(this: T, val: boolean): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase>(this: T, func: ScopedWhereFunction<InstanceType<T>, Scoped<T['_queryScopes']>>): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase>(this: T, val: PartialArray<InstanceType<T>> | PickRelations<InstanceType<T>> | Partial<ModelDataWithRelationDataSearchable<InstanceType<T>>>): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase, C extends WhereColumn<InstanceType<T>>>(this: T, column: LiteralColumn<InstanceType<T>, C>, operator: Op | SqlOperator, value: WhereValue<InstanceType<T>, C>): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase, C extends WhereColumn<InstanceType<T>>>(this: T, column: LiteralColumn<InstanceType<T>, C>, value: WhereValue<InstanceType<T>, C>): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase>(this: T, statement: Wrap): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase>(this: T, column: WhereCatchAllColumn<InstanceType<T>> | boolean | WhereFunction<InstanceType<T>> | RawQuery | PartialArray<InstanceType<T>> | Wrap | (OrmStrict extends true ? never : PickRelations<T>), operator?: WhereOperator<Op | SqlOperator>, value?: any): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']>;
  public static where<T extends typeof ModelBase>(this: T, _column: unknown, _operator?: unknown, _value?: unknown): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']> {
    throw notRegistered(this, 'where');
  }

  /**
   * Updates single or multiple records at once with provided value based on condition
   *
   * @param _data - data to set
   */
  public static update<T extends typeof ModelBase>(this: T, _data: Partial<InstanceType<T>>): UpdateQueryBuilder<InstanceType<T>> & Scoped<T['_queryScopes']> {
    throw notRegistered(this, 'update');
  }

  /**
   * Tries to find all models with given primary keys
   */
  public static find<T extends typeof ModelBase>(this: T, _pks: any[]): Promise<Array<InstanceType<T>>> {
    throw notRegistered(this, 'find');
  }

  /**
   * Tries to get first result from db
   *
   * Orders by Primary key, if pk not exists then by unique constraints and lastly by CreateAt if no unique columns exists.
   */
  public static first<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>> & Scoped<T['_queryScopes']>) => void): Promise<InstanceType<T>>;
  public static first<T extends typeof ModelBase>(this: T): Promise<InstanceType<T>> {
    throw notRegistered(this, 'first');
  }

  /**
   * Tries to get first result from db
   *
   * Orders by Primary key, if pk not exists then by unique constraints and lastly by CreateAt if no unique columns exists.
   */
  public static last<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>> & Scoped<T['_queryScopes']>) => void): Promise<InstanceType<T>>;
  public static last<T extends typeof ModelBase>(this: T): Promise<InstanceType<T>> {
    throw notRegistered(this, 'last');
  }

  /**
   * Tries to get newest result from db. It throws if model dont have CreatedAt decorated property
   */
  public static newest<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>> & Scoped<T['_queryScopes']>) => void): Promise<InstanceType<T>>;
  public static newest<T extends typeof ModelBase>(this: T): Promise<InstanceType<T>> {
    throw notRegistered(this, 'newest');
  }

  /**
   * Tries to get oldest result from db. It throws if model dont have CreatedAt decorated property
   */
  public static oldest<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>> & Scoped<T['_queryScopes']>) => void): Promise<InstanceType<T>>;
  public static oldest<T extends typeof ModelBase>(this: T): Promise<InstanceType<T>> {
    throw notRegistered(this, 'oldest');
  }

  /**
   * Returns total count of entries in db for this model
   */
  public static count<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>> & Scoped<T['_queryScopes']>) => void): Promise<number>;
  public static count<T extends typeof ModelBase>(this: T): Promise<number> {
    throw notRegistered(this, 'count');
  }

  /**
   * Tries to find all models in db. If not all exists, throws exception
   */
  public static findOrFail<T extends typeof ModelBase>(this: T, _pks: any[]): Promise<Array<InstanceType<T>>> {
    throw notRegistered(this, 'findOrFail');
  }

  /**
   * gets model by specified pk, if not exists, returns null
   *
   */
  public static get<T extends typeof ModelBase>(this: T, _pk: any): Promise<InstanceType<T>> {
    throw notRegistered(this, 'get');
  }

  /**
   * Finds model by specified pk. If model not exists in db throws exception
   *
   */
  public static getOrFail<T extends typeof ModelBase>(this: T, _pk: any): Promise<InstanceType<T>> {
    throw notRegistered(this, 'getOrFail');
  }

  /**
   *
   * Checks if model with pk key or unique fields exists and if not creates one AND NOT save in db
   * NOTE: it checks for unique fields constraint
   */
  public static getOrNew<T extends typeof ModelBase>(this: T, _data?: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    throw notRegistered(this, 'getOrNew');
  }

  /**
   * Creates query on this model. used for quering db for partial data, to perform some kind of operations
   * that dont need full ORM model to involve, or other non standard operations eg. joins or raw data queries based on this model
   */
  public static query<T extends typeof ModelBase>(this: T): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']> {
    throw notRegistered(this, 'query');
  }

  /**
   * Populates relation data. It returns query builder that can be used to fetch data from db
   *
   * @param _relation - relation name
   * @param _owner - owner model
   */
  public static populate<R extends typeof ModelBase>(_relation: string, _owner: ModelBase | number | string): ISelectQueryBuilder<Array<InstanceType<R>>> & Scoped<R['_queryScopes']> {
    throw notRegistered(this, 'populate');
  }

  /**
   * Selects data from db. It returns query builder that can be used to fetch data from db
   *
   */
  public static select<T extends typeof ModelBase>(this: T): ISelectQueryBuilder<Array<InstanceType<T>>> & Scoped<T['_queryScopes']> {
    throw notRegistered(this, 'select');
  }

  /**
   *
   * Checks if model with pk key / unique fields exists and if not creates one and saves to db
   * NOTE: it checks for unique fields too.
   *
   * @param data - model width data to check
   */
  public static getOrCreate<T extends typeof ModelBase>(this: T, _pk: string | number | null, _data?: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    throw notRegistered(this, 'getOrCreate');
  }

  /**
   * Creates new model & saves is to db
   *
   * @param  data - initial model data
   */
  public static create<T extends typeof ModelBase>(this: T, _data: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    throw notRegistered(this, 'create');
  }

  /**
   * Deletes rows by primary key, or without one returns a DELETE to narrow with `where()`; executing it
   * un-narrowed throws, `truncate()` clears the table. A SoftDelete model gets an UPDATE of DeletedAt instead.
   *
   * @param pk - primary key or a list of keys; one composite key goes in a list ( `[[1, 'a']]` ) or as an object by column
   */
  public static destroy<T extends typeof ModelBase>(this: T, _pk?: any | any[]): DeleteQueryBuilder<InstanceType<T>> & Scoped<T['_queryScopes']> {
    throw notRegistered(this, 'destroy');
  }

  /**
   * Checks if model exists in db
   */
  public static exists(): Promise<boolean> {
    throw notRegistered(this, 'exists');
  }

  public static whereExists<R extends typeof ModelBase, T extends typeof ModelBase>(this: T, _qOrR: string | ISelectQueryBuilder<T>, _func?: WhereFunction<InstanceType<R>>): ISelectQueryBuilder<Array<InstanceType<T>>> {
    throw notRegistered(this, 'whereExists');
  }

  public static whereNotExists<R extends typeof ModelBase, T extends typeof ModelBase>(this: T, _qOrR: string | ISelectQueryBuilder<T>, _func?: WhereFunction<InstanceType<R>>): ISelectQueryBuilder<Array<InstanceType<T>>> {
    throw notRegistered(this, 'whereNotExists');
  }

  /**
   * Runs `_callback` inside a transaction on this model's connection. The transaction commits
   * when the callback resolves and rolls back when it throws — see `OrmDriver.transaction`.
   * Resolves with whatever the callback returned.
   */
  public static transaction<T extends typeof ModelBase, R>(this: T, _callback: (trx: OrmDriver) => Promise<R>, _options?: ITransactionOptions): Promise<R> {
    throw notRegistered(this, 'transaction');
  }

  constructor(data?: Partial<M>) {
    this.setDefaults();

    if (data) {
      this.fill(data as any);
    }
  }

  /**
   * Fills the model from a database row: columns, relations, and every other key of the row ( join columns,
   * aliases ). For data from the application or a request use `fill()`.
   *
   * @param data - a row
   */
  public hydrate(data: Partial<this>) {
    this.forgetDefaults(data);
    this.Container.resolve(Array.ofType(ModelHydrator)).forEach((h) => h.hydrate(this, data));
  }

  /**
   * Fills the model from application or request data. Takes only what the model descriptor names: its columns
   * and its relations, and not its `@Guarded()` ones unless `options.withGuarded` is set. A belongs-to relation
   * whose foreign key is guarded counts as guarded too.
   *
   * @param data - values by column or relation name
   * @param options - fill options
   */
  public fill(data: Partial<this>, options?: IFillOptions): void {
    const guarded = options?.withGuarded ? [] : this.guardedKeys();
    const values = guarded.length === 0 ? data : (Object.fromEntries(Object.entries(data).filter(([key]) => !guarded.includes(key))) as Partial<this>);

    this.forgetDefaults(values);
    this.Container.resolve(Array.ofType(ModelInputHydrator)).forEach((h) => h.fill(this, values));
  }

  private guardedKeys(): string[] {
    const guarded = this.ModelDescriptor?.Guarded ?? [];
    if (guarded.length === 0) {
      return guarded;
    }

    // a belongs-to relation writes its foreign key on save, so it would bypass the guard on that key
    const viaRelation = [...(this.ModelDescriptor?.Relations ?? [])].filter(([, r]) => r.Type === RelationType.One && guarded.includes(r.ForeignKey)).map(([name]) => name);
    return [...guarded, ...viaRelation];
  }

  private forgetDefaults(data: Partial<this>): void {
    // the hydrators skip an undefined value, so such a column keeps its default
    for (const [column, value] of Object.entries(data)) {
      if (value !== undefined) {
        this.__defaults__.delete(column);
      }
    }
  }

  /**
   * Columns that still hold the value the constructor filled in from the column default, and that the caller did not
   * set since: not in the constructor's data, a `fill()` or a `hydrate()`, not through a relation, not by assigning another value.
   * An assignment of the very value the default gave is not seen.
   */
  public defaultedColumns(): string[] {
    const throughRelation = effectiveForeignKeys(this);

    return [...this.__defaults__].filter(([column, value]) => !throughRelation.has(column) && Object.is(Reflect.get(this, column), value)).map(([column]) => column);
  }

  /**
   *
   * Attachess model to proper relation an sets foreign key
   *
   * @param data - model to attach
   */
  public attach(data: ModelBase) {
    // TODO: refactor this, to not check every time for relation
    // do this as map or smth
    for (const [, v] of this.ModelDescriptor!.Relations.entries()) {
      // Constructor identity, not class name. Name matching pushed the row into *every*
      // relation whose target happened to share a name, so a model with two relations to
      // the same target received it twice ( B26 ), and it breaks under minification ( A9 ).
      if (v.TargetModel !== (data as any).constructor) {
        continue;
      }

      switch (v.Type) {
        case RelationType.One:
          ((this as any)[v.Name] as SingleRelation<ModelBase>).attach(data);
          break;

        case RelationType.Many: {
          // Set the child's back-reference to this owner, when the child declares one.
          const rel = [...data.ModelDescriptor!.Relations.entries()].find((e) => e[1].ForeignKey === v.ForeignKey);
          if (rel) {
            (data as any)[rel[0]].Value = this;
          }

          ((this as any)[v.Name] as Relation<ModelBase, ModelBase, typeof ModelBase>).push(data);
          break;
        }

        case RelationType.ManyToMany:
          // No back-reference: the link lives in the junction table, not on the target row.
          // The `push` is written out again rather than shared with the Many case above —
          // the two are only coincidentally similar, and the missing `break` that used to
          // join them was one reordering away from silently breaking.
          ((this as any)[v.Name] as Relation<ModelBase, ModelBase, typeof ModelBase>).push(data);
          break;

        default:
          break;
      }
    }
  }

  /**
   * Extracts all data from model. It takes only properties that exists in DB
   *
   * Properties declared with `@Hidden()` are always omitted - see `descriptor.Hidden`.
   */
  public dehydrate(options?: IDehydrateOptions): ModelData<this> {
    return this.Container.resolve(StandardModelDehydrator).dehydrate(this, {
      ...options,
      omit: [...(options?.omit ?? []), ...(this.ModelDescriptor?.Hidden ?? [])],
    }) as ModelData<this>;
  }

  /**
   *
   * Extracts all data from model with relation data. Relation data are dehydrated recursively.
   *
   * Properties declared with `@Hidden()` are always omitted, relations included.
   *
   * @param omit - fields to omit
   */
  dehydrateWithRelations(options?: IDehydrateOptions): ModelDataWithRelationData<this> {
    return this.Container.resolve(StandardModelWithRelationsDehydrator).dehydrate(this, {
      ...options,
      omit: [...(options?.omit ?? []), ...(this.ModelDescriptor?.Hidden ?? [])],
    }) as ModelDataWithRelationData<this>;
  }

  /**
   * An unsaved copy - `save()` inserts it. It takes every column but the primary key and `omit`
   * ( `@Hidden()` ones too, unlike `dehydrate()` ), and no snapshot.
   *
   * `relations` names populated hasMany / manyToMany relations to carry, dotted for depth
   * ( `['Offers.Localisations', 'Comments']` ). hasMany members are cloned the same way.
   * manyToMany members are not: the copy links the same targets, each with a clone of its
   * junction row. belongsTo relations are not carried - their foreign key columns are.
   *
   * @param options - columns to leave out, relations to carry
   */
  public clone(options?: { omit?: string[]; relations?: string[] }): this {
    const descriptor = this.ModelDescriptor!;
    const copy = new (this.constructor as Constructor<this>)();
    _copyColumns(this, copy, descriptor, options?.omit).forEach((column) => copy.__defaults__.delete(column));

    const paths = _.groupBy(options?.relations ?? [], (path) => path.split('.')[0]);
    for (const [name, nested] of Object.entries(paths)) {
      const relation = descriptor.Relations.get(name);
      // eslint-disable-next-line security/detect-object-injection
      const source = (this as this & Record<string, unknown>)[name] as Relation<ModelBase, ModelBase>;

      if (!relation || (relation.Type !== RelationType.Many && relation.Type !== RelationType.ManyToMany)) {
        throw new OrmException(`${descriptor.Name} has no hasMany or manyToMany relation ${name} to clone`);
      }
      if (source?.Populated !== true) {
        throw new OrmException(`relation ${name} of ${descriptor.Name} is not populated, populate it before cloning`);
      }

      const deeper = nested.map((path) => path.split('.').slice(1).join('.')).filter((path) => path !== '');
      if (relation.Type === RelationType.ManyToMany && deeper.length > 0) {
        throw new OrmException(`relation ${name} of ${descriptor.Name} is many-to-many, its targets are linked, not cloned: ${deeper.join(', ')} cannot be carried`);
      }

      // eslint-disable-next-line security/detect-object-injection
      const target = (copy as this & Record<string, unknown>)[name] as Relation<ModelBase, ModelBase>;
      for (const member of source) {
        if (relation.Type === RelationType.ManyToMany) {
          target.add(member, source.junction(member)?.clone());
        } else {
          target.add(member.clone({ relations: deeper }));
        }
      }
      target.Populated = true;
    }

    return copy;
  }

  public toSql(onlyDirty?: boolean): Partial<this> {
    const vals = this.Container.resolve(ModelToSqlConverter).toSql(this) as Partial<this>;

    if (onlyDirty) {
      return _.pick(vals, this.changeSet().map((c) => c.Column));
    }

    return vals;
  }

  /**
   * deletes enitt from db. If model have SoftDelete decorator, model is marked as deleted
   */
  public async destroy() {
    const keys = pkColumns(this.ModelDescriptor!);
    if (keys.length === 0 || missingKeyColumns(this, keys).length !== 0) {
      return;
    }

    const pk = this.PrimaryKeyValue;

    // In a list: the static destroy() reads a bare composite tuple as a list of keys.
    const query = (this.constructor as typeof ModelBase).destroy([pk]) as unknown as DeleteQueryBuilder<ModelBase> | UpdateQueryBuilder<ModelBase>;
    query.Context.instanceWrite = true;
    query.Context.writeHints = modelWriteHints(this);
    const operation = this.ModelDescriptor!.SoftDelete?.DeletedAt ? 'soft-delete' : 'delete';

    // `any` as before: the early return above resolves to undefined, which IModelBase.destroy() does not declare
    const hooks = rowHooks(operation, 'instance', query.Driver, [this]);
    const result: any = await withRowHooks(hooks, query.Driver, () => this.destroyRow(query, hooks));

    return result;
  }

  private async destroyRow(query: DeleteQueryBuilder<ModelBase> | UpdateQueryBuilder<ModelBase>, hooks: RowHooks | undefined): Promise<unknown> {
    const lock = versionLock(this);
    if (lock && query instanceof UpdateQueryBuilder) {
      query.update(withVersion(lock, query.Value));
    }
    whereVersion(lock, query);

    const result: unknown = await query;
    settleVersion(lock, result, this);
    hooks?.confirmWrite(this, result);

    const deletedAt = this.ModelDescriptor?.SoftDelete?.DeletedAt;
    if (deletedAt && query instanceof UpdateQueryBuilder && rowCount(result) !== 0) {
      const written: unknown = Reflect.get(query.Value, deletedAt);
      Reflect.set(this, deletedAt, written);
      // The row holds it now, so it is no change a later update() would write.
      this.snapshotColumn(deletedAt, written);
    }

    return result;
  }

  /**
   * If model can be in achived state - sets archived at date and saves it to db
   */
  public async archive() {
    // The descriptor default is `{ ArchivedAt: '' }`, so only the column name tells an @Archived() model.
    if (!this.ModelDescriptor!.Archived?.ArchivedAt) {
      throw new OrmException(`archive() of ${this.ModelDescriptor!.Name}: the model declares no @Archived() column`);
    }
    refuseWriteOfMissingTable(this.ModelDescriptor!);

    assertUpdateKey(this.ModelDescriptor!, this);

    const driver = modelDriver(this.constructor);
    const hooks = rowHooks('archive', 'instance', driver, [this]);
    return await withRowHooks(hooks, driver, () => this.archiveRow(hooks));
  }

  private async archiveRow(hooks: RowHooks | undefined): Promise<IUpdateResult> {
    const archivedAt = this.ModelDescriptor!.Archived.ArchivedAt;
    const previous: unknown = Reflect.get(this, archivedAt);
    Reflect.set(this, archivedAt, DateTime.utc());

    // The change set, as update() writes it: a column another write changed since the load is not reverted.
    // Never the soft-delete column: instance destroy() leaves the property unset, and without a snapshot
    // every column is pending.
    const deletedAt = this.ModelDescriptor!.SoftDelete?.DeletedAt;
    const held = hooks?.heldColumns(this);
    const columns = [...new Set([...this.pendingColumns(), archivedAt])].filter((column) => column !== deletedAt && (column === archivedAt || !held?.has(column)));
    const values = updateValues(this, columns);

    const lock = versionLock(this);
    const { query } = this.createUpdateQuery();
    query.Context.instanceWrite = true;
    guardRelationKeys(query, [this], 'update');
    query.update(withVersion(lock, values));
    query.Context.writeHints = modelWriteHints(this, columns);
    wherePk(query, this.ModelDescriptor!, this.PrimaryKeyValue);
    whereVersion(lock, query);

    let result: IUpdateResult;
    try {
      result = await query;
      settleVersion(lock, result, this);
    } catch (err) {
      Reflect.set(this, archivedAt, previous);
      throw err;
    }

    // The written columns are in the database now - that is the baseline for the next update(); a row the statement did not reach keeps its changes.
    writeBackRelationKeys(this);
    if (rowCount(result) === 0) Reflect.set(this, archivedAt, previous);
    else this.takeSnapshot();
    hooks?.confirmWrite(this, result);

    return result;
  }

  /**
   * Writes the columns that differ from the snapshot.
   *
   * The change set is `changeSet()` - the snapshot diff, which also covers a foreign key that was
   * re-pointed through its relation - so re-assigning a column its current value produces no
   * UPDATE, and a column written A -> B -> A is not written back.
   *
   * A model with no snapshot ( never hydrated ) reports every column as changed, which is the
   * right answer: there is no baseline to be more precise than.
   *
   * @param data - optional patch, applied with fill() first
   */
  public async update(data?: Partial<this>) {
    // before the change set: without the table's columns it is empty and the update would resolve writing nothing
    refuseWriteOfMissingTable(this.ModelDescriptor!);

    if (data) {
      this.fill(data);
    }

    // Nothing to write: no statement and no hook. Checked against the diff, so re-assigning a column its current
    // value produces no UPDATE.
    if (this.pendingColumns().length === 0) {
      return { RowsAffected: 0, LastInsertId: 0 };
    }

    assertUpdateKey(this.ModelDescriptor!, this);

    const driver = modelDriver(this.constructor);
    const hooks = rowHooks('update', 'instance', driver, [this]);
    return await withRowHooks(hooks, driver, () => this.updateRow(hooks));
  }

  /** The changed columns but the key and the version column: what update() writes. */
  private pendingColumns(): string[] {
    const lock = versionLock(this);
    const keyColumns = this.ModelDescriptor!.PrimaryKey ?? [];
    return this.changeSet()
      .map((c) => c.Column)
      .filter((c) => !keyColumns.includes(c) && c !== lock?.column);
  }

  private async updateRow(hooks: RowHooks | undefined) {
    const result = {
      RowsAffected: 0,
      LastInsertId: 0,
    };

    const lock = versionLock(this);
    // Read again after the before-update hooks: a column they changed is written too.
    const pending = this.pendingColumns();
    // Asked before the return: without a statement the hooks that hold a column must not run after the write.
    const held = hooks?.heldColumns(this);
    if (pending.length === 0) {
      return result;
    }

    const changed = held === undefined ? pending : pending.filter((c) => !held.has(c));
    const [heldChange] = held ?? [];

    const updatedAt = this.ModelDescriptor!.Timestamps.UpdatedAt;
    const restoreStamp = updatedAt ? columnRestore([this], [updatedAt]) : undefined;
    if (updatedAt) {
      (this as ModelBase & Record<string, unknown>)[updatedAt] = DateTime.utc();
      if (!changed.includes(updatedAt)) {
        changed.push(updatedAt);
      }
    }

    // A relation-managed key set to undefined is written by neither toSql() nor updateValues(): nothing to write.
    const values = withVersion(lock, changed.length === 0 ? {} : updateValues(this, changed));
    const empty = Object.keys(values).length === 0;
    if (empty && heldChange === undefined) {
      return result;
    }

    const { query } = this.createUpdateQuery();
    // A statement that changes nothing still asks the query middlewares whether the caller may write this row.
    const kept = empty ? heldChange : undefined;
    if (kept !== undefined) {
      Reflect.set(values, kept, RawQuery.create(quoterOf(query).quote(kept)));
    }
    query.Context.instanceWrite = true;
    guardRelationKeys(query, [this], 'update', restoreStamp);
    query.update(values);
    query.Context.writeHints = modelWriteHints(this, kept === undefined ? changed : []);
    wherePk(query, this.ModelDescriptor!, this.PrimaryKeyValue);
    whereVersion(lock, query);

    const updateResult = await query;
    settleVersion(lock, updateResult, this);

    writeBackRelationKeys(this);
    settleUpdate(hooks, this, updateResult, kept !== undefined && changed.length !== 0, restoreStamp);

    return updateResult;
  }

  /**
   * Save all changes to db. It creates new entry id db or updates existing one if
   * primary key exists
   */
  public async insert(insertBehaviour: InsertBehaviour = InsertBehaviour.None) {
    refuseWriteOfMissingTable(this.ModelDescriptor!);
    refuseReplace(this.ModelDescriptor!, insertBehaviour);
    const driver = modelDriver(this.constructor);
    const hooks = rowHooks('insert', 'instance', driver, [this], insertBehaviour);
    return await withRowHooks(hooks, driver, () => this.insertRow(insertBehaviour, hooks));
  }

  /** Runs after the before-insert hooks, so a key or a NOT NULL column a hook sets is there for the checks and the conversion. */
  private async insertRow(insertBehaviour: InsertBehaviour, hooks: RowHooks | undefined) {
    // Both run BEFORE the query is built, so an `assigned` key that was never supplied fails
    // without touching the database.
    generateClientSideKeys(this, this.ModelDescriptor!);
    assertAssignedKeys(this, this.ModelDescriptor!);
    const undoVersion = startVersion(this);

    const { query, description } = this.createInsertQuery();
    query.Context.instanceWrite = true;
    const sResponseMapper = query.Container.resolve(ServerResponseMapper);
    const values = insertValues(this);
    guardRelationKeys(query, [this], 'insert');

    _applyInsertBehaviour(query, description, values, this, insertBehaviour, () => _upsertTarget(this, description));

    // Only an `auto` key needs the database to tell us what it became. Asking for RETURNING
    // where the dialect supports it beats reading an identity counter, and is the shape
    // orm-uow needs to backfill cascaded children.
    const needsKeyBack = pkColumns(description).some((c) => pkGeneration(description, c) === 'auto');
    if (needsKeyBack && insertBehaviour !== InsertBehaviour.InsertOrUpdate && query.Driver.supportedFeatures().insertReturning) {
      query.returning(pkColumns(description));
    }

    query.attachMiddleware({
      afterQuery: (data: IInsertResult) => {
        // Do not overwrite a key the caller already supplied ( uuid / assigned strategies ).
        const key = lacksKey(this) ? sResponseMapper.insertedKeys(data, query)?.[0] : undefined;
        if (key !== undefined) {
          setPkValue(this, description, hydratedKey(description, key));
        }

        return data;
      },
    });

    // Awaited here, not by the caller: the afterQuery middleware above backfills a generated key
    // during execution, and the snapshot must include it. Taken only after the await - a throw
    // leaves the model exactly as dirty as it was.
    const result = await query.values(values).catch((err: unknown) => {
      undoVersion();
      throw err;
    });

    writeBackRelationKeys(this);
    this.takeSnapshot();
    hooks?.confirmInsert(this, result, sResponseMapper);

    return result;
  }

  /**
   * `update()` when every key column holds a key `insert()` would store as it is, otherwise `insert()`. `0` and `''`
   * are keys, except where `insert()` generates or refuses them (see `storesKeyAsGiven()`). A new model whose UPDATE
   * reached no row is inserted; a loaded one is not, its row was deleted.
   */
  public async insertOrUpdate() {
    if (storesKeyAsGiven(this)) {
      const result = await this.update();
      if (!this.IsNew || result.RowsAffected !== 0) {
        return result;
      }
    }
    return await this.insert();
  }

  /**
   * Persists this model and everything reachable from it in one transaction.
   *
   * The graph is diffed against the snapshots taken when it was loaded, sorted so that a
   * parent is inserted before any child that references it, and executed as inserts, then
   * updates restricted to the columns that actually changed, then junction rows, then the
   * orphan policy of every relation that lost a member.
   *
   * A relation that was never populated is invisible: `Items: OrderItem[] = []` on a freshly
   * constructed model deletes nothing. That is the deliberate divergence from TypeORM.
   *
   * @param options - `{ reload: true }` to diff against current database state instead of the
   *                  hydration snapshot; `{ chunk: n }` to bound batched statement size.
   */
  public async save(options?: ISaveOptions): Promise<ISaveResult> {
    // `UnitOfWork` is referenced only inside this body, never at module-evaluation time, so
    // the model.ts -> unit-of-work.ts -> ... -> model.ts cycle stays safe under ESM. Do not
    // move this into a field initializer or an extends clause.
    return await UnitOfWork.save(this, options);
  }

  /**
   * Gets model data from database and returns as fresh instance.
   *
   * If primary key is not fetched, tries to load by columns with unique constraint.
   * If there is no unique columns or primary key, throws error
   */
  public async fresh(): Promise<this> {
    const { query, description } = this.createSelectQuery();
    query.select('*');

    _preparePkWhere(description, query, this);
    _prepareOrderBy(description, query);

    // TODO: rethink all cast of this type?
    return (await query.firstOrFail()) as this;
  }

  /**
   * Refresh model from database.
   *
   * If no primary key is set, tries to fetch data base on columns
   * with unique constraints. If none exists, throws exception
   */
  public async refresh(): Promise<void> {
    let model: this | null = null;

    model = await this.fresh();

    const returned = model as unknown as Record<string, unknown>;
    for (const c of this.ModelDescriptor!.Columns) {
      // An ignored property the row did not return is in-memory state only; setDefaults() leaves
      // it unset, so undefined means "not returned".
      if (c.Ignore && returned[c.Name] === undefined) {
        continue;
      }

      (this as any)[c.Name] = (model as any)[c.Name];
      this.__defaults__.delete(c.Name);
    }

    // Every column now holds what the database holds - that is the new baseline, not the one
    // captured before the refresh.
    this.takeSnapshot();
  }

  public toJSON() {
    return this.dehydrate();
  }

  /**
   * sets default values for model. values are taken from DB default column prop
   */
  protected setDefaults() {
    const keys = this.ModelDescriptor!.PrimaryKey ?? [];
    this.ModelDescriptor!.Columns?.forEach((c) => {
      if (c.Ignore) {
        return;
      }

      // A `@Primary() @Uuid()` key is the database's to generate, whichever source the columns came from; an
      // application-generated key is `@Primary({ generated: 'uuid' })`, filled by generateClientSideKeys() below.
      if (c.Uuid && !keys.includes(c.Name)) {
        (this as any)[c.Name] = uuidv4();
      } else if (c.DefaultValue instanceof RawQuery) {
        // a server-side expression (postgres `gen_random_uuid()`, `CURRENT_TIMESTAMP`): left unset so the insert takes it
      } else {
        (this as any)[c.Name] = c.DefaultValue;
      }

      const filled: unknown = Reflect.get(this, c.Name);
      if (filled !== undefined) {
        this.__defaults__.set(c.Name, filled);
      }
    });

    // `uuid` primary keys are generated at construction so the value is available to callers
    // and to cascaded children before the row ever reaches the database.
    generateClientSideKeys(this, this.ModelDescriptor!);

    if (this.ModelDescriptor!.Timestamps.CreatedAt) {
      (this as ModelBase & Record<string, unknown>)[this.ModelDescriptor!.Timestamps.CreatedAt] = DateTime.utc();
    }

    for (const [, rel] of this.ModelDescriptor!.Relations) {
      if (rel.Factory) {
        (this as any)[rel.Name] = rel.Factory(this, rel, this.Container, []);
      } else if (rel.RelationClass) {
        if (isClass(rel.RelationClass)) {
          (this as any)[rel.Name] = this.Container.resolve(rel.RelationClass, [this, rel, []]);

        } else if (_.isFunction(rel.RelationClass)) {
          (this as any)[rel.Name] = this.Container.resolve(rel.RelationClass(), [this, rel, []]);
        }
        else {
          throw new OrmException(`RelationClass for relation ${rel.Name} is not a class or a function returning class`);
        }
      } else {
        (this as any)[rel.Name] = new SingleRelation(this, rel.TargetModel, rel, undefined);
      }
    }
  }

  protected createSelectQuery() {
    return createQuery(this.constructor, SelectQueryBuilder);
  }

  protected createUpdateQuery() {
    return createQuery(this.constructor, UpdateQueryBuilder);
  }

  protected createInsertQuery() {
    return createQuery(this.constructor, InsertQueryBuilder);
  }
}

registerModelBase(ModelBase);


// A composite key is an always-truthy tuple: check every part. A scalar 0 or '' counts as missing here, unlike in
// destroy(): MySQL generates a key for an AUTO_INCREMENT 0, and the mappers report a key only when the database made one.
function lacksKey(model: ModelBase): boolean {
  const current: unknown = model.PrimaryKeyValue;
  return Array.isArray(current) ? current.some((v) => v === null || v === undefined) : !current;
}

/**
 * Whether `insert()` would write every key column as given. It generates or refuses `null`, `undefined` and `''` (an
 * `auto` key is left to the database, an empty `uuid` replaced, an empty `assigned` refused) and an AUTO_INCREMENT `0`,
 * for which MySQL generates a key unless NO_AUTO_VALUE_ON_ZERO is set.
 */
function storesKeyAsGiven(model: ModelBase): boolean {
  const descriptor = model.ModelDescriptor!;
  return pkColumns(descriptor).every((column) => {
    const value: unknown = Reflect.get(model, column);
    if (value === null || value === undefined || value === '') {
      return false;
    }
    // An @Int64() key holds its zero as '0' or 0n.
    const zero = value === 0 || value === 0n || value === '0';
    return !zero || descriptor.Columns.find((c) => c.Name === column)?.AutoIncrement !== true;
  });
}

/**
 * ON CONFLICT needs one arbiter: the key when the row carries it, else the single unique
 * constraint the row carries. Naming every unique column at once matches no single constraint on
 * postgres or sqlite. With several unique constraints there is nothing to choose, so the old
 * default stays: MySQL's ON DUPLICATE KEY ignores the target and keeps working there.
 */
function _upsertTarget(row: any, description: IModelDescriptor): string[] | undefined {
  const keys = pkColumns(description);
  const has = (c: string) => row[c] !== undefined && row[c] !== null;
  if (keys.every(has)) {
    return keys;
  }

  return _businessKeyTarget((c) => Reflect.get(row, c), description);
}

/**
 * The static upsert's arbiter: the single non-key unique constraint the row carries in full, also when it carries its
 * key (an upsert by a business key), else the key. The untargeted form names the key too on postgres (which flags it
 * `Unique`), and the key with a unique column matches no constraint on postgres or sqlite. A NULL member is carried
 * only by a NULLS NOT DISTINCT constraint: any other never conflicts on it.
 */
function _businessKeyTarget(valueOf: (column: string) => unknown, description: IModelDescriptor): string[] | undefined {
  const carries = (constraint: IUniqueConstraint) => constraint.columns.every((c) => valueOf(c) !== undefined && (valueOf(c) !== null || constraint.nullsNotDistinct));
  // A redundant unique index on the columns of a UNIQUE is the same target.
  const carried = _.uniqBy(_uniqueConstraints(description).filter(carries), (constraint) => JSON.stringify([...constraint.columns].sort()));
  if (carried.length > 1) {
    return undefined;
  }

  const keys = pkColumns(description);
  return carried.length === 1 ? carried[0].columns : keys.length > 0 ? keys : undefined;
}

interface IUniqueConstraint {
  columns: string[];
  nullsNotDistinct: boolean;
}

/**
 * The model's non-key unique constraints. A column of a composite UNIQUE is flagged `Unique` too, but alone it matches
 * no constraint: its constraint is the set of the columns that name it in `UniqueConstraints`.
 */
function _uniqueConstraints(description: IModelDescriptor): IUniqueConstraint[] {
  const named = new Map<string, IUniqueConstraint>();
  const single: IUniqueConstraint[] = [];
  for (const column of description.Columns) {
    if (column.UniqueConstraints) {
      for (const name of column.UniqueConstraints) {
        const constraint = named.get(name) ?? { columns: [], nullsNotDistinct: column.NullsNotDistinct?.includes(name) === true };
        constraint.columns.push(column.Name);
        named.set(name, constraint);
      }
    } else if (column.Unique && !column.PrimaryKey) {
      single.push({ columns: [column.Name], nullsNotDistinct: false });
    }
  }

  // A constraint holding the whole key is implied by it: UNIQUE (TenantId, Id) is no business key.
  const keys = pkColumns(description);
  return [...single, ...[...named.values()].filter((constraint) => !(keys.length > 0 && keys.every((k) => constraint.columns.includes(k))))];
}

/**
 * The columns `getOrCreate()` still has to match when `matched` holds no key of the model in full: not every driver flags
 * the members of a composite unique key `Unique`. A model with no unique key at all has none.
 */
function _compositeKeyColumns(description: IModelDescriptor, data: object, matched: Set<string>): string[] {
  const keys = pkColumns(description);
  const constraints = _uniqueConstraints(description).map((constraint) => constraint.columns);
  if (constraints.length === 0 || [keys, ...constraints].some((columns) => columns.length > 0 && columns.every((c) => matched.has(c)))) {
    return [];
  }

  const carried = constraints.filter((columns) => columns.every((c) => Reflect.get(data ?? {}, c) !== undefined));
  if (carried.length === 0) {
    throw new InvalidArgument(`getOrCreate() of ${description.Name} needs a value for every column of a unique key: ${constraints.map((columns) => `(${columns.join(', ')})`).join(' or ')}`);
  }

  return _.uniq(carried.flat()).filter((c) => !matched.has(c));
}

/**
 * The columns an upsert's conflict clause updates: the ones the insert writes. A column the insert leaves out would
 * otherwise get its DEFAULT over the stored value. A written conflict-target column stays, though it changes nothing:
 * without it the clause can become DO NOTHING, which returns no row, and a row found by a unique column would not come
 * back with its key.
 *
 * On a conflict `@CreatedAt` keeps its stored value and `@UpdatedAt` takes `DateTime.utc()` through the column's
 * converter, as `update()` writes it. VALUES stays as the model holds it, so a new row is written as a plain insert
 * writes it. With nothing else to update nothing is stamped, and the clause stays DO NOTHING.
 *
 * A model's column that still holds the default its constructor filled in (`defaultedColumns()`) is left out as well:
 * the caller did not set it. The `@SoftDelete()` column stays, so an upsert restores a soft-deleted row it hits.
 */
function _upsertColumns(query: InsertQueryBuilder, description: IModelDescriptor, values: object, row?: ModelBase): Array<string | RawQuery> {
  const written = new Set(
    Object.entries(values)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k),
  );
  const defaulted = new Set(row?.defaultedColumns());
  const { CreatedAt: createdAt, UpdatedAt: updatedAt } = description.Timestamps;
  const set = (column: string) => !defaulted.has(column) || column === description.SoftDelete.DeletedAt;

  const columns = description.Columns.filter(
    (c) => !c.PrimaryKey && !c.Virtual && !c.Ignore && c.Name !== description.VersionColumn && c.Name !== createdAt && c.Name !== updatedAt && written.has(c.Name) && set(c.Name),
  ).map((c) => c.Name);

  if (!updatedAt || columns.length === 0) {
    return columns;
  }

  return [...columns, RawQuery.create(`${quoterOf(query).quote(updatedAt)} = ?`, [columnToDb(description, updatedAt, DateTime.utc())])];
}

function _applyInsertBehaviour(query: InsertQueryBuilder, description: IModelDescriptor, values: object, row: unknown, insertBehaviour: InsertBehaviour, upsertTarget: () => string[] | undefined): void {
  switch (insertBehaviour) {
    case InsertBehaviour.InsertOrIgnore:
      query.orIgnore();
      break;
    case InsertBehaviour.InsertOrUpdate:
      query.onDuplicate(upsertTarget()).update(_upsertColumns(query, description, values, row instanceof ModelBase ? row : undefined));
      break;
    case InsertBehaviour.InsertOrReplace:
      query.orReplace();
      break;
  }
}

function _copyColumns(source: ModelBase, copy: ModelBase, descriptor: IModelDescriptor, omit: string[] = []): string[] {
  const skip = [...pkColumns(descriptor), ...omit];
  const values = source as ModelBase & Record<string, unknown>;
  const target = copy as ModelBase & Record<string, unknown>;
  const copied: string[] = [];

  for (const column of descriptor.Columns) {
    // eslint-disable-next-line security/detect-object-injection
    const value = values[column.Name];
    // a relation can be listed among the columns too ( seen with a @Filterable relation )
    if (skip.includes(column.Name) || value === undefined || descriptor.Relations.has(column.Name)) {
      continue;
    }

    // eslint-disable-next-line security/detect-object-injection
    target[column.Name] = value instanceof DateTime ? value : _.cloneDeep(value);
    copied.push(column.Name);
  }

  return copied;
}

function _preparePkWhere(description: IModelDescriptor, query: ISelectQueryBuilder<any>, model: ModelBase) {
  // NOTE: `if (description.PrimaryKey)` used to be false for the '' default. An empty ARRAY is
  // truthy, so this must be an explicit length check or no-primary-key models would stop
  // falling back to their unique columns.
  if (hasPk(description)) {
    wherePk(query, description, model.PrimaryKeyValue);
  } else {
    const unique = description.Columns.filter((x) => x.Unique);
    if (unique.length !== 0) {
      for (const c of unique) {
        query.where(c.Name, '=', (model as any)[c.Name]);
      }
    } else {
      throw new OrmException('Model dont have primary key set or columns with unique constraint, cannot fetch model from database');
    }
  }
}

function _prepareOrderBy(description: IModelDescriptor, query: IOrderByBuilder, order?: SortOrder) {
  // orderByPk emits one ORDER BY term per key column and reports whether the model has a
  // primary key at all - see the note in _preparePkWhere on why a length check is required.
  if (orderByPk(query, description, order ?? SortOrder.DESC)) {
    return;
  }

  const unique = description.Columns.filter((c) => c.Unique);
  if (unique.length !== 0) {
    unique.forEach((c) => query.order(c.Name, order ?? SortOrder.DESC));
  } else if (description.Timestamps?.CreatedAt) {
    query.order(description.Timestamps.CreatedAt, order ?? SortOrder.DESC);
  } else if (description.Timestamps?.UpdatedAt) {
    query.order(description.Timestamps.UpdatedAt, order ?? SortOrder.DESC);
  }
}

function _orderByCreation(description: IModelDescriptor, query: IOrderByBuilder, order: SortOrder, entity: string): void {
  if (!description.Timestamps?.CreatedAt) {
    throw new OrmException(`cannot fetch ${entity} entity - CreateAt column not exists in model/db`);
  }

  query.order(description.Timestamps.CreatedAt, order);
}

/** The first row in the order `orderBy` adds, among those `callback` leaves. */
async function _firstOrdered<T extends typeof ModelBase>(model: T, orderBy: (description: IModelDescriptor, query: IOrderByBuilder) => void, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<InstanceType<T>> {
  const { query, description } = createQuery(model, SelectQueryBuilder);
  orderBy(description, query);
  callback?.(query);

  return (await query.first()) as InstanceType<T>;
}

function _selectByKeys<T extends typeof ModelBase>(model: T, pks: unknown[]): SelectQueryBuilder<Array<InstanceType<T>>> {
  const { query, description } = createQuery(model, SelectQueryBuilder<Array<InstanceType<T>>>);
  query.select('*');
  whereAnyPk(query, description, pks);
  return query;
}

function _selectByKey(model: typeof ModelBase, pk: unknown): SelectQueryBuilder {
  const { query, description } = createQuery(model, SelectQueryBuilder);
  query.select('*');
  wherePk(query, description, pk);
  _prepareOrderBy(description, query);
  return query;
}


/**
 * The keys of `data` that name neither a column nor a relation, bound as they are since no converter exists for them:
 * a model whose table was missing when the Orm read it knows only its declared columns, and its static update writes the rest.
 */
function _undescribedValues(data: object, descriptor: IModelDescriptor): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([key, value]) => value !== undefined && !descriptor.Relations.has(key) && !descriptor.Columns.some((c) => c.Name === key)));
}

function _rowsOf(data: unknown): unknown[] {
  return Array.isArray(data) ? data : [data];
}

/** A list with a plain row stays a bulk statement: its instances run their row hooks, the statement the bulk pair. */
function _markInstanceInsert(query: InsertQueryBuilder, instances: readonly ModelBase[], data: unknown): void {
  if (instances.length > 0 && instances.length === _rowsOf(data).length) {
    query.Context.instanceWrite = true;
  }
}

/**
 * Runs the key strategies over every row before any SQL is built, so a missing `assigned` key fails with a clear
 * message instead of a NOT NULL violation. A refused row puts back the keys and versions the rows before it were given.
 */
function _startInsertRows(rows: readonly object[], description: IModelDescriptor, restoreRows: () => void): void {
  try {
    rows.forEach((row) => {
      generateClientSideKeys(row, description);
      assertAssignedKeys(row, description);
      startVersionOf(description, row, row instanceof ModelBase);
    });
  } catch (err) {
    restoreRows();
    throw err;
  }
}

/**
 * Runs the before-insert hooks of a static insert, ahead of the key strategies and the conversion as in
 * ModelBase.insert(): a hook may supply a key or a NOT NULL column. Runs none and answers false when a hook asks for a
 * transaction and none is open: the insert then enters itself again inside one. Never a savepoint.
 */
async function _beforeStaticInsert(hooks: RowHooks | undefined, driver: OrmDriver): Promise<boolean> {
  if (hooks === undefined) return true;
  if (hooks.transactional && driver.Transactions.Current === undefined) return false;
  await hooks.before();
  return true;
}

/** With hooks the statement runs here: the after-insert hooks need the keys it backfills. */
function _afterStaticInsert(query: InsertQueryBuilder, hooks: RowHooks | undefined, instances: readonly ModelBase[]): InsertQueryBuilder | Promise<IUpdateResult> {
  if (hooks === undefined) return query;
  return (async () => {
    const result = await query;
    // One count for the whole statement: a multi-row insert writes every row or fails.
    const mapper = query.Container.resolve(ServerResponseMapper);
    for (const instance of instances) hooks.confirmInsert(instance, result, mapper);
    await hooks.after();
    return result;
  })();
}

/** One column of the rows a select returns, in its model form, nulls left out: `whereIn()` converts each value for the target column again. */
async function _columnValues(query: SelectQueryBuilder, descriptor: IModelDescriptor, column: string): Promise<unknown[]> {
  const rows = await query.asRaw<Record<string, unknown>[]>();
  return rows.filter((row) => row[column] !== null && row[column] !== undefined).map((row) => hydratedValue(descriptor, column, row));
}

/** `column` of the owner row, read by an executed select of the owner's model, so its query middlewares confine it. */
function _ownerColumn(model: typeof ModelBase, descriptor: IModelDescriptor, ownerKey: unknown, column: string): Promise<unknown[]> {
  const { query } = createQuery(model, SelectQueryBuilder);
  query.clearColumns();
  query.select(column);
  wherePk(query, descriptor, ownerKey);
  return _columnValues(query, descriptor, column);
}

/** Restricts the select it is attached to to the keys `keys()` reads when the select runs. */
class TargetKeysMiddleware extends QueryMiddleware {
  // After the authz guard (95), which would judge one key as a single-object load; the caller's conditions are
  // grouped before the key is ANDed, so the place among the later middlewares does not matter.
  public order = 96;

  constructor(
    private readonly key: string,
    private readonly keys: () => Promise<unknown[]>,
  ) {
    super();
  }

  public afterQueryCreation(): void {
    // Attached after the builder exists: never called.
  }

  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    if (!(query instanceof SelectQueryBuilder)) return;
    const keys = await this.keys();
    // The caller's conditions become one group first, so an orWhere() among them cannot leave the key condition.
    query.groupWhere().whereIn(this.key, keys);
  }
}

/** A select of `target` limited to the keys `keys()` reads when it runs: the owner's and junction's own queries, never a sub-select inside it, which their middlewares would not confine. */
function _targetsWhereKeyIn(target: Class<ModelBase>, key: string, keys: () => Promise<unknown[]>): SelectQueryBuilder {
  const { query } = createQuery(target, SelectQueryBuilder);
  query.attachMiddleware(new TargetKeysMiddleware(key, keys));
  return query;
}

/** A select of the has-many rows of the owner with the key `ownerKey`, read first when the relation joins on another column than the key. */
function _childrenOfOwner(model: typeof ModelBase, descriptor: IModelDescriptor, relation: IRelationDescriptor, ownerKey: unknown): SelectQueryBuilder {
  const { TargetModel, ForeignKey, PrimaryKey: sourceKey } = relation;
  if (sourceKey && !_.isEqual(pkColumns(descriptor), [sourceKey])) {
    return _targetsWhereKeyIn(TargetModel, ForeignKey, () => _ownerColumn(model, descriptor, ownerKey, sourceKey));
  }

  const { query } = createQuery(TargetModel, SelectQueryBuilder);
  query.where(ForeignKey, ownerKey);
  return query;
}

/** Bound to each model class at registration (orm.ts), so `this` is the class. */
const staticMixins = <M>(mixins: M & ThisType<typeof ModelBase>): M => mixins;

export const MODEL_STATIC_MIXINS = staticMixins({
  getModelDescriptor(): IModelDescriptor {
    const dsc = extractModelDescriptor(this);

    if (!dsc) {
      throw new OrmException(`Model ${this.name} has no descriptor`);
    }

    return dsc;
  },

  getRelationDescriptor(relation: string): IRelationDescriptor {
    const descriptor = findRelation(this.getModelDescriptor(), relation);
    if (!descriptor) {
      throw new OrmException(`Model ${this.name} has no relation ${relation}`);
    }

    return descriptor;
  },

  truncate(): TruncateTableQueryBuilder {
    const { query } = createQuery(this, TruncateTableQueryBuilder, false);
    return query;
  },

  driver(): OrmDriver {
    return modelDriver(this);
  },

  populate(relation: string, owner: ModelBase | number | string): SelectQueryBuilder {
    const modelDescriptor = this.getModelDescriptor();
    const relationDescriptor = modelDescriptor.Relations.get(relation);

    if (!relationDescriptor) {
      throw new OrmException(`Model ${this.name} has no relation ${relation}`);
    }

    const ownerKey = owner instanceof ModelBase ? owner.PrimaryKeyValue : owner;

    // belongsTo and many-to-many build the target model's query, so query middlewares (authz-orm access marks,
    // tenancy, soft delete) apply the rules of the rows it returns.
    switch (relationDescriptor.Type) {
      case RelationType.One: {
        const foreignKey = relationDescriptor.ForeignKey;
        // A loaded owner already passed its own scope, so its key is not read again. A column the instance was not
        // loaded with reads null as well, so a null key is read from the owner instead.
        const loaded: unknown = owner instanceof ModelBase ? Reflect.get(owner, foreignKey) : undefined;
        if (loaded !== undefined && loaded !== null) {
          return _targetsWhereKeyIn(relationDescriptor.TargetModel, relationDescriptor.PrimaryKey, () => Promise.resolve([loaded]));
        }

        // `this`, not the descriptor's SourceModel: a relation declared on a base class names the base.
        return _targetsWhereKeyIn(relationDescriptor.TargetModel, relationDescriptor.PrimaryKey, () => _ownerColumn(this, modelDescriptor, ownerKey, foreignKey));
      }

      case RelationType.ManyToMany: {
        const junctionModel = relationDescriptor.JunctionModel;
        const junctionDescriptor = junctionModel ? extractModelDescriptor(junctionModel) : undefined;
        if (!junctionModel || !junctionDescriptor) {
          throw new OrmException(`relation ${relation} on ${modelDescriptor.Name} has no junction model`);
        }

        const sourceKey = relationDescriptor.PrimaryKey;
        const junctionSourceKey = relationDescriptor.JunctionModelSourceModelFKey_Name!;
        const junctionTargetKey = relationDescriptor.JunctionModelTargetModelFKey_Name!;
        const linkedKeys = async (): Promise<unknown[]> => {
          const owners = await _ownerColumn(this, modelDescriptor, ownerKey, sourceKey);
          if (owners.length === 0) {
            return [];
          }

          const { query: links } = createQuery(junctionModel, SelectQueryBuilder);
          links.clearColumns();
          links.select(junctionTargetKey);
          links.whereIn(junctionSourceKey, owners);
          return _columnValues(links, junctionDescriptor, junctionTargetKey);
        };
        return _targetsWhereKeyIn(relationDescriptor.TargetModel, relationDescriptor.ForeignKey, linkedKeys);
      }

      case RelationType.Virtual:
      case RelationType.Query:
        throw new OrmException(`Query population for relation type ${RelationType[relationDescriptor.Type]} is not supported yet`);

      case RelationType.Many:
        return _childrenOfOwner(this, modelDescriptor, relationDescriptor, ownerKey);

      default:
        throw new OrmException(`unknown relation type ${relationDescriptor.Type} for relation ${relation} on ${modelDescriptor.Name}`);
    }
  },

  query(): SelectQueryBuilder {
    const { query } = createQuery(this, SelectQueryBuilder);
    return query;
  },

  // No select('*') here: the column list only appends, so a later select('Id') would compile to `*,Id`;
  // an empty list compiles to `*` anyway.
  select(): SelectQueryBuilder {
    const { query } = createQuery(this, SelectQueryBuilder);
    return query;
  },

  where(column: string | boolean | WhereFunction<any> | RawQuery | Wrap | {}, operator?: Op | any, value?: any): SelectQueryBuilder {
    const { query } = createQuery(this, SelectQueryBuilder);

    // where() reads the form from the argument count: a two-argument call must arrive as two.
    return arguments.length < 3 ? query.where(column, operator) : query.where(column, operator, value);
  },

  update<T extends typeof ModelBase>(data: Partial<InstanceType<T>>) {
    if (data instanceof ModelBase) {
      throw new OrmException(`use model::update() function to update model`);
    }

    const { query, description, container } = createQuery(this, UpdateQueryBuilder);
    const converter = container.resolve(ObjectToSqlConverter);
    const values = { ..._undescribedValues(data, description), ...(converter.toSql(data, description) as Record<string, unknown>) };
    // An empty update stays refused by the compiler rather than becoming a write of the stamp alone.
    const updatedAt = description.Timestamps?.UpdatedAt;
    if (updatedAt && Object.keys(values).length !== 0 && !Object.prototype.hasOwnProperty.call(values, updatedAt)) {
      Object.assign(values, converter.toSql({ [updatedAt]: DateTime.utc() }, description));
    }
    // a bulk update has no old version to match, but it must still invalidate every copy read before it
    const version = bulkVersionColumn(description, values);
    return version ? query.update(values).increment(version) : query.update(values);
  },

  all(page?: number, perPage?: number) {
    const { query } = createQuery(this, SelectQueryBuilder);

    query.select('*');
    if (page !== undefined && page >= 0 && perPage !== undefined && perPage > 0) {
      query.take(perPage).skip(page * perPage);
    }

    return query;
  },

  /**
   * Try to insert new value
   */
  async insert<T extends typeof ModelBase>(this: T, data: InstanceType<T> | Partial<InstanceType<T>> | Array<InstanceType<T>> | Array<Partial<InstanceType<T>>>, insertBehaviour: InsertBehaviour = InsertBehaviour.None): Promise<IUpdateResult> {


    const { query, description, container } = createQuery(this, InsertQueryBuilder);
    refuseWriteOfMissingTable(description);
    refuseReplace(description, insertBehaviour);

    const instances = _rowsOf(data).filter((row): row is ModelBase => row instanceof ModelBase);
    _markInstanceInsert(query, instances, data);
    const hooks = rowHooks('insert', 'static', query.Driver, instances, insertBehaviour);
    if (!(await _beforeStaticInsert(hooks, query.Driver))) {
      return await query.Driver.transaction(async () => await this.insert(data, insertBehaviour));
    }

    const converter = container.resolve(ObjectToSqlConverter);
    const sResponseMapper = query.Container.resolve(ServerResponseMapper);
    // what generateClientSideKeys() and startVersionOf() change below: a refused insert puts it back
    const restoreRows = columnRestore(_rowsOf(data).filter((row): row is object => typeof row === 'object' && row !== null), [...pkColumns(description), ...(description.VersionColumn ? [description.VersionColumn] : [])]);

    if (Array.isArray(data)) {
      if (data.length === 0) {
        return { RowsAffected: 0, LastInsertId: 0 };
      }
      
      if (insertBehaviour !== InsertBehaviour.None) {
        throw new OrmException(`insert behaviour is not supported with arrays`);
      }

      _startInsertRows(data as Array<InstanceType<T>>, description, restoreRows);

      query.values(
        (data as Array<InstanceType<T>>).map((d) => {
          if (d instanceof ModelBase) {
            return insertValues(d);
          }
          return converter.toSql(d, description);
        }),
      );
    } else {
      _startInsertRows([data], description, restoreRows);

      const values = data instanceof ModelBase ? insertValues(data) : (converter.toSql(data, description) as {} | {}[]);
      _applyInsertBehaviour(query, description, values, data, insertBehaviour, () => _businessKeyTarget((c) => Reflect.get(values, c), description));
      query.values(values);
    }

    guardRelationKeys(query, instances, 'insert', restoreRows);

    const autoKey = pkColumns(description).some((c) => pkGeneration(description, c) === 'auto');
    if (autoKey && query.Driver.supportedFeatures().insertReturning) {
      query.returning(pkColumns(description));
    }

    const iMidleware = {
      afterQuery: (result: IInsertResult) => {
        const rows = Array.isArray(data) ? (data as Array<InstanceType<T>>) : [data as InstanceType<T>];
        const keys = rows.some((v) => v instanceof ModelBase && lacksKey(v)) ? sResponseMapper.insertedKeys(result, query) : undefined;
        rows.forEach((v, idx) => {
          const key = keys?.[idx];
          if (key !== undefined && v instanceof ModelBase && lacksKey(v)) {
            setPkValue(v, description, hydratedKey(description, key));
          }
        });
        // Without keys for every row ( see ServerResponseMapper.insertedKeys ) nothing is assigned:
        // callers needing them must re-select or insert the models one at a time.

        // Every persist path re-baselines after its statement, and the baseline is taken after
        // the backfill above so it carries whatever key the statement produced: the model is
        // re-baselined to exactly what the statement wrote, no more. The relation keys are
        // written back first because the payload took them from the relation ( `toSql()` reads
        // the target's join column ) and not from the model's own foreign-key column - without
        // the write-back the baseline would record a column value the row does not hold, and the
        // model would read dirty right after a successful insert.
        //
        // A plain-object payload is not a model and has nothing to snapshot; a model whose key
        // could not be mapped positionally is still in the database, so it is re-baselined too -
        // it just carries no key, and cannot be updated through this instance until one is set.
        rows.forEach((v) => {
          if (v instanceof ModelBase) {
            writeBackRelationKeys(v);
            v.takeSnapshot();
          }
        });

        return result;
      },
    };

    query.attachMiddleware(iMidleware);

    return _afterStaticInsert(query, hooks, instances);
  },

  async find<T extends typeof ModelBase>(this: T, pks: any[]): Promise<Array<InstanceType<T>>> {
    return await _selectByKeys(this, pks);
  },

  async findOrFail<T extends typeof ModelBase>(this: T, pks: any[]): Promise<Array<InstanceType<T>>> {
    const result = await _selectByKeys(this, pks);
    if (result.length !== pks.length) {
      throw new Error(`could not find all results for model ${this.name}`);
    }

    return result;
  },

  async get<T extends typeof ModelBase>(this: T, pk: any): Promise<InstanceType<T>> {
    return (await _selectByKey(this, pk).first()) as InstanceType<T>;
  },

  async getOrFail<T extends typeof ModelBase>(this: T, pk: any): Promise<InstanceType<T>> {
    return (await _selectByKey(this, pk).firstOrFail()) as InstanceType<T>;
  },

  destroy<T extends typeof ModelBase>(pks?: any | any[]): DeleteQueryBuilder<InstanceType<T>> | UpdateQueryBuilder<InstanceType<T>> {
    const description = extractModelDescriptor(this)!;

    // `undefined` is "no keys given"; a null key or an empty list is a caller bug, not "every row".
    if (pks === null) {
      throw new OrmException('Cannot destroy by a null primary key; to delete by a condition call destroy() without arguments and narrow it with where()');
    }

    const data = pks === undefined ? undefined : Array.isArray(pks) ? pks : [pks];
    if (data?.length === 0) {
      throw new OrmException('Cannot delete empty array of primary keys');
    }

    const { query } = description.SoftDelete?.DeletedAt ? createQuery(this, UpdateQueryBuilder) : createQuery(this, DeleteQueryBuilder);

    if (description.SoftDelete?.DeletedAt) {
      (query as UpdateQueryBuilder<never>).update({
        [description.SoftDelete.DeletedAt]: DateTime.utc(),
      });
    }

    if (data) {
      whereAnyPk(query, description, data);
    } else {
      query.requireWhere();
    }

    return query;
  },

  async create<T extends typeof ModelBase>(this: T, data: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    const entity = new this(data) as InstanceType<T>;
    await (entity as ModelBase).insert();
    return entity;
  },

  async getOrCreate<T extends typeof ModelBase>(this: T, pk: string | number | null, data: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    const { query, description } = createQuery(this as any, SelectQueryBuilder);

    // pk constrain
    if (hasPk(description) && pk !== null) {
      wherePk(query, description, pk);
    }

    // PostgreSQL and MySQL report a primary key column as Unique too. A key column is matched by `pk` when
    // one is given, and skipped when `data` lacks it (a generated key); a missing non-key Unique value still rejects.
    const matched = new Set<string>();
    description.Columns.filter((c) => c.Unique || c.PrimaryKey).forEach((c) => {
      if (c.PrimaryKey && pk !== null) {
        return;
      }

      const value: unknown = Reflect.get(data ?? {}, c.Name);
      if (c.PrimaryKey && value === undefined) {
        return;
      }

      query.andWhere(c.Name, value);
      matched.add(c.Name);
    });

    if (!hasPk(description) || pk === null) {
      for (const column of _compositeKeyColumns(description, data, matched)) {
        query.andWhere(column, Reflect.get(data, column));
      }
    }

    _prepareOrderBy(description, query);

    let entity = await query.first();

    if (!entity) {
      entity = new this(data);
      await (entity as ModelBase).insert();
      return entity;
    }

    return entity;
  },

  async getOrNew<T extends typeof ModelBase>(this: T, data?: Partial<InstanceType<T>>): Promise<InstanceType<T>> {
    const { query, description } = createQuery(this as any, SelectQueryBuilder);

    // check for all unique columns ( unique constrain )
    // skip columns that don't have a value in the provided data
    description.Columns.filter((c) => c.Unique || c.PrimaryKey || (c.UniqueConstraints?.length ?? 0) > 0).forEach((c) => {
      const value = (data as any)?.[c.Name];
      if (value !== undefined) {
        query.andWhere(c.Name, value);
      }
    });

    _prepareOrderBy(description, query);

    let entity = await query.first();

    if (!entity) {

      const toHydrate = { ...data };
      // Do not carry an auto-increment key into a brand new model; the engine assigns it.
      // Every key column is checked, not just the first, so a composite key with an
      // auto-increment member is stripped correctly.
      pkColumns(description).forEach((name) => {
        const col = description.Columns.find((c) => c.Name === name);
        if (col?.AutoIncrement) {
          delete (toHydrate as any)[name];
        }
      });

      entity = new this(toHydrate);
      return entity;
    }

    return entity;
  },

  async exists<T extends typeof ModelBase>(this: T, pk: any) {
    const { query, description } = createQuery(this as any, SelectQueryBuilder);
    // pk constrain
    if (hasPk(description) && pk !== null) {
      wherePk(query, description, pk);
    }

    const q = query.clearColumns();
    pkColumns(description).forEach((c) => q.select(c));

    const result = await q.first();
    if (result) {
      return true;
    }

    return false;
  },

  whereExists<T extends typeof ModelBase, Z extends ModelBase<unknown> | ModelBase<unknown>[]>(this: T, qOrRel: ISelectQueryBuilder<Z> | string, callback: WhereFunction<InstanceType<T>>) {
    const { query } = createQuery(this as any, SelectQueryBuilder);

    query.whereExist(qOrRel, callback);

    return query;
  },

  whereNotExists<T extends typeof ModelBase, Z extends ModelBase<unknown> | ModelBase<unknown>[]>(this: T, qOrRel: ISelectQueryBuilder<Z> | string, callback: WhereFunction<InstanceType<T>>) {
    const { query } = createQuery(this as any, SelectQueryBuilder);

    query.whereNotExists(qOrRel, callback);

    return query;
  },

  async first<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<InstanceType<T>> {
    return await _firstOrdered(this, (d, q) => _prepareOrderBy(d, q, SortOrder.ASC), callback);
  },

  async last<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<InstanceType<T>> {
    return await _firstOrdered(this, (d, q) => _prepareOrderBy(d, q, SortOrder.DESC), callback);
  },

  async newest<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<InstanceType<T>> {
    return await _firstOrdered(this, (d, q) => _orderByCreation(d, q, SortOrder.DESC, 'newest'), callback);
  },

  async oldest<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<InstanceType<T>> {
    return await _firstOrdered(this, (d, q) => _orderByCreation(d, q, SortOrder.ASC, 'oldest'), callback);
  },

  async count<T extends typeof ModelBase>(this: T, callback?: (builder: IWhereBuilder<InstanceType<T>>) => void): Promise<number> {
    const { query } = createQuery(this as any, SelectQueryBuilder);

    query.count('*', 'count');

    if (callback) {
      callback(query);
    }

    const row = await query.takeFirst().asRaw<{ count: number | string }>();
    return Number(row?.count ?? 0);
  },

  async transaction<T extends typeof ModelBase, R>(this: T, callback: (trx: OrmDriver) => Promise<R>, options?: ITransactionOptions): Promise<R> {
    const dsc = this.getModelDescriptor();
    // the descriptor's driver answers for a model bound by hand, with no Orm behind it
    return (DI.resolve(ORM_CONNECTION, [dsc.Connection, this]) ?? dsc.Driver!).transaction(callback, options);
  }
});

export const _modelProxyFactory = (_c: IContainer, model: Constructor<ModelBase>) => {
  return new model();
};

DI.register(_modelProxyFactory).asToken(ORM_MODEL_FACTORY);
