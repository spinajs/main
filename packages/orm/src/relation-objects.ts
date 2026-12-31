/* eslint-disable prettier/prettier */
import { InsertBehaviour, RelationType, ServerResponseMapper } from './interfaces.js';
import type { IRelationDescriptor, IModelDescriptor, ForwardRefFunction, IRelation, ISelectQueryBuilder, IRelationSyncStatement, QueryScope } from './interfaces.js';
import { DI, NewInstance } from '@spinajs/di';
import type { Class, Constructor, ResolveResult } from '@spinajs/di';
import { DateTime } from 'luxon';
import { isThenable } from '@spinajs/util';
import { InvalidOperation } from '@spinajs/exceptions';
import { createQuery, DeleteQueryBuilder, InsertQueryBuilder, QueryBuilder, SelectQueryBuilder, UpdateQueryBuilder } from './builders.js';
import { autoKeyColumns, constructedJunctionColumns, junctionRow, setJunctionProperties, settleJunction } from './junction-rows.js';
import type { IJunctionColumns, IJunctionLink } from './junction-rows.js';
import type { ModelBase } from './model.js';
import _ from 'lodash';
import type { OrmDriver } from './driver.js';
import { extractModelDescriptor } from './descriptor.js';
import { hydratedKey, hydratedValue } from './column-values.js';
import { assertAssignedKeys, generateClientSideKeys, isCompositePk, pkColumns, pkKeyStringFor, pkValueOf, setPkValue, whereNotAnyPk, wherePk } from './primary-keys.js';
import { captureWriteState, refuseWriteOfMissingTable, startVersion, startVersionOf } from './versioning.js';
import { OrmException } from './exceptions.js';
import { identityKey } from './identity-map.js';
import { leaveStoredOwner, linkKeyOf, missingKeyColumns } from './relation-keys.js';
import { ORM_CONNECTION } from './tokens.js';
import type { IQueryStatement } from './statements.js';

/**
 * Runs a `sync()` callback on the statement itself, so marks other packages put on it stay on it. The where statements
 * the list built, and their connectors, are restored afterwards whatever the callback did to them; the ones it added become one
 * group ANDed with them: the callback narrows what `sync()` reaches and cannot widen it past the owner.
 */
function applySyncCallback(statement: IRelationSyncStatement, callback?: (this: IRelationSyncStatement) => void): void {
  if (!callback) {
    return;
  }

  const own = [...statement.Statements];
  const connectors = own.map((s) => s.Boolean);
  // A `void` return type accepts an async function; what it adds after an await would land outside the group. A
  // builder is a thenable too (`return this.where(...)`), and its `then` would run it.
  const returned: unknown = callback.call(statement);
  if (isThenable(returned) && !(returned instanceof QueryBuilder)) {
    // Only a native promise can reject unhandled; `then` of any other thenable is never called, it could run it.
    if (returned instanceof Promise) void returned.catch(() => undefined);
    throw new OrmException('the sync() callback must be synchronous: it returned a promise, and conditions added after an await would not be confined to the owner');
  }

  const added = statement.Statements.filter((s) => !own.includes(s));
  own.forEach((s, i) => (s.Boolean = connectors[i]));
  statement.Statements.splice(0, statement.Statements.length, ...own);

  if (added.length !== 0) {
    statement.andWhere(function () {
      this.Statements.push(...added);
    });
  }
}

/** Adds the owner key of a lazy populate marked like createQuery's scopes, so an OR of the populate callback cannot capture it. */
function whereOwnerKey<Q extends { Statements: IQueryStatement[] }>(query: Q, addKey: (query: Q) => void): Q {
  const from = query.Statements.length;
  addKey(query);
  for (const statement of query.Statements.slice(from)) {
    statement.Scope = true;
  }

  return query;
}

/**
 * Builds the equality used by every keyed set operation.
 *
 * Same reference is always equal. Two DIFFERENT rows are equal only when every key column is
 * set on both and the flattened key strings match — a fresh, unsaved model ( undefined key )
 * never equals another row, so two new models are two members, not one. The previous
 * `differenceBy` iteratee stringified undefined keys and collapsed all unsaved rows into one.
 */
function pkComparator(pKey: string[]): (a: any, b: any) => boolean {
  return (a: any, b: any) => {
    if (a === b) {
      return true;
    }

    if (pKey.length === 0) {
      return false;
    }

    const isSet = (x: any) => pKey.every((k) => x?.[k] !== null && x?.[k] !== undefined);
    if (!isSet(a) || !isSet(b)) {
      return false;
    }

    return pkKeyStringFor(a, pKey) === pkKeyStringFor(b, pKey);
  };
}

/**
 * A set operation with no comparator falls back to primary key equality, which needs key
 * columns to exist. Comparing keyless rows silently matches nothing ( or everything ), so
 * fail loudly instead.
 */
function assertSetOpKeys(pKey: string[], callback?: (a: any, b: any) => boolean): void {
  if (!callback && pKey.length === 0) {
    throw new OrmException('set operation compares by primary key, but the model declares no primary key columns; pass an explicit comparator callback');
  }
}

/**
 * Pure, in-memory set algebra over model collections. Nothing here touches the database —
 * apply a result with `relation.set(...)` and persist it with `sync()` / `update()` / `save()`.
 */
export class Dataset {
  /**
   * Calculates the symmetric difference between the relation data and the provided dataset —
   * members of either set that are not in the other. In-memory only; persist with `sync()`.
   *
   * @param dataset - data to compare
   * @param callback - function to compare objects, if none provided - primary key value is used
   */
  public static diff<R>(dataset: R[], callback?: (a: R, b: R) => boolean) {
    return (datasetB: R[], pKey: string[]) => {
      assertSetOpKeys(pKey, callback);
      const eq = callback ?? pkComparator(pKey);

      // members of dataset that are not in the relation data
      const result = _.differenceWith(dataset, [...datasetB], eq);

      // members of the relation data that are not in dataset
      const result2 = _.differenceWith([...datasetB], dataset, eq);

      return [...result, ...result2];
    };
  }

  /**
   * Calculates the intersection between the relation data and the provided dataset.
   * In-memory only; persist with `sync()`.
   *
   * @param dataset - dataset to compare
   * @param callback - function to compare models, if not set it is compared by primary key value
   */
  public static intersection<R>(dataset: R[], callback?: (a: R, b: R) => boolean) {
    return (datasetB: R[], pKey: string[]) => {
      assertSetOpKeys(pKey, callback);
      const eq = callback ?? pkComparator(pKey);
      return _.intersectionWith(dataset, [...datasetB], eq);
    };
  }

  /**
   * Calculates the union of the relation data and the provided dataset. Members already
   * present ( by primary key or comparator ) are kept once, the relation's own instance
   * winning over the incoming duplicate. Unsaved models compare by reference, so they are
   * always appended. In-memory only; persist with `sync()`.
   *
   * @param dataset - data to add
   * @param callback - function to compare models, if not set it is compared by primary key value
   */
  public static union<R>(dataset: R[], callback?: (a: R, b: R) => boolean) {
    return (datasetB: R[], pKey: string[]) => {
      assertSetOpKeys(pKey, callback);
      const eq = callback ?? pkComparator(pKey);

      const result = [...datasetB];
      for (const item of dataset) {
        if (!result.some((existing) => eq(existing, item))) {
          result.push(item);
        }
      }

      return result;
    };
  }
}

/**
 * Iterable list of populated relation entities
 *
 * It allows to add / remove objects to relation
 */
@NewInstance()
export abstract class Relation<R extends ModelBase<R>, O extends ModelBase<O>, Q extends typeof ModelBase<R> = typeof ModelBase<R>> extends Array<R> implements IRelation<R, O> {
  public TargetModelDescriptor: IModelDescriptor | null;

  public Populated: boolean = false;

  protected Driver: OrmDriver;

  protected Model: Constructor<R> | ForwardRefFunction;

  /**
   * Array methods that derive a new collection ( `splice`, `filter`, `slice`, `concat`,
   * `map`, … ) construct `new this.constructor[Symbol.species](len)` by default. That would
   * call this class's constructor with no relation descriptor, and the very next line
   * dereferences `this.Relation.TargetModel` — so `order.Items.splice(0, 1)` threw
   * `Cannot read properties of undefined (reading 'TargetModel')`.
   *
   * Deriving plain arrays is also the right semantics: a slice of a relation is a list of
   * models, not a relation with an owner.
   */
  static get [Symbol.species]() {
    return Array;
  }

  constructor(protected Owner: O, protected Relation: IRelationDescriptor, objects?: R[]) {
    super();

    if (objects) {
      this.push(...objects);
    }

    this.Model = this.Relation.TargetModel as any; // TODO: fix typings
    this.TargetModelDescriptor = extractModelDescriptor(this.Model);

    if (this.TargetModelDescriptor) {
      const driver = DI.resolve(ORM_CONNECTION, [this.TargetModelDescriptor.Connection, this.Relation.TargetModel]);
      if (driver) this.Driver = driver;
    }
  }

  /**
   * The owner-side value this relation joins on.
   *
   * A relation names exactly ONE source column (`IRelationDescriptor.PrimaryKey`), so a
   * composite-key owner must contribute only that column's value. `Owner.PrimaryKeyValue`
   * would be a tuple, which binds an array into a single `?` and fails with
   * `SQLITE_RANGE: column index out of range`.
   *
   * For a single-column key `Relation.PrimaryKey` IS the model's key column, so this returns
   * exactly what `Owner.PrimaryKeyValue` did.
   */
  protected get OwnerJoinValue(): any {
    const key = this.Relation?.PrimaryKey;
    return key ? (this.Owner as any)[key] : this.Owner.PrimaryKeyValue;
  }

  /** Refuses a write keyed by the owner when the owner has no join value: `<fk> IS NULL` would reach every orphan row. */
  protected assertOwnerKey(write: string): void {
    const key = this.Relation?.PrimaryKey;
    const keys = key ? [key] : pkColumns(this.Owner.ModelDescriptor!);
    const column = keys[0];
    // Only a single-column join value is checked; a composite owner key binds no single column and is left alone.
    if (keys.length === 0 || (keys.length === 1 && missingKeyColumns(this.Owner, keys).length !== 0)) {
      throw new OrmException(`${write} of relation ${this.Relation.Name} of ${this.Owner.constructor.name} needs the owner's key value (${column})`);
    }
  }

  /**
   * Adds the members to what `save()` takes for stored in this list. A row taken off the list stays in it, because
   * `update()` does not delete that row; after `sync()` the list itself is the baseline.
   */
  protected addMembersToBaseline(): void {
    const { Name, ForeignKey } = this.Relation;
    const snapshot = this.Owner.Snapshot;
    const stored = snapshot?.Relations.get(Name);
    if (!snapshot || !stored) {
      return;
    }

    const known = new Set(stored.map((key) => identityKey(key)));
    const added = this.filter((member) => !known.has(identityKey(member.PrimaryKeyValue)));
    snapshot.Relations.set(Name, [...stored, ...added.map((member) => member.PrimaryKeyValue as unknown)]);

    const links = snapshot.LinkKeys.get(Name);
    if (links) {
      snapshot.LinkKeys.set(Name, [...links, ...added.map((member) => Reflect.get(member, ForeignKey) as unknown)]);
    }
  }

  /** A rolled-back write leaves the members as they were, as a failed `save()` does. */
  protected async write(statements: () => Promise<void>): Promise<void> {
    const restore = captureWriteState([...this]);
    try {
      await this.Driver.transaction(statements);
    } catch (err) {
      restore();
      throw err;
    }
  }

  /** Names this relation on a statement the list built itself. */
  protected ownStatement<B extends QueryBuilder>(query: B): B {
    query.Context.relationSync = { relation: this.Relation.Name, owner: this.Owner.constructor as Constructor<ModelBase> };
    return query;
  }

  /**
   * Removes all members matching the predicate. In-memory only — the database changes on the
   * next `sync()` ( orphan delete ) or `save()` ( orphan policy ).
   *
   * @param compare - predicate selecting members to remove
   */
  public remove(compare: (a: R) => boolean): R[];

  /**
   * Removes the given model or models, matched by primary key ( an unsaved model, having no
   * key, is matched by reference ). In-memory only — persist with `sync()` / `save()`.
   *
   * @param obj - data to remove
   */
  public remove(obj: R | R[]): R[];
  public remove(obj: R | R[] | ((a: R) => boolean)): R[] {
    let toRemove: R[];

    if (_.isFunction(obj)) {
      toRemove = [...this].filter(obj);
    } else {
      const candidates = Array.isArray(obj) ? obj : [obj];
      const eq = pkComparator(pkColumns(this.TargetModelDescriptor!));
      toRemove = [...this].filter((member) => candidates.some((c) => eq(member, c)));
    }

    this.set((data) => data.filter((d) => !toRemove.includes(d)));

    return toRemove;
  }

  /**
   * Adds a member. In-memory only — persist with `sync()` / `save()`.
   *
   * @param member - model to add
   * @param junction - many-to-many only: the junction row's own columns, written with the link
   */
  public add(member: R, junction?: ModelBase | object): void {
    if (junction !== undefined) {
      throw new OrmException(`relation ${this.Relation.Name} has no junction table, junction data is for many-to-many relations only`);
    }

    this.push(member);
  }

  /**
   * The junction row linking `member` to the owner. Many-to-many only — `undefined` elsewhere.
   */
  public junction<J extends ModelBase = ModelBase>(_member: R): J | undefined {
    return undefined;
  }

  /**
   * Delete all objects from relation ( alias for empty )
   */
  public async clear(): Promise<void> {
    this.empty();
  }

  /**
   * Clears relation data
   */
  public empty() {
    this.length = 0;
  }

  /**
   * Synchronize relation data with db
   * NOTE: it removes data from db that are not in relation
   *
   * @param callback - applied, with the builder as `this`, to every update and delete statement the call builds itself
   *        ( the orphan delete or soft-delete stamp ), before it runs; not to the select of existing links or the inserts
   */
  public abstract sync(callback?: (this: IRelationSyncStatement) => void): Promise<void>;

  /**
   * Updates or ads data to relation
   * It will not delete data from db that are not in relation. It will only update or insert new data.
   * Only dirty models are updated.
   */
  public abstract update(): Promise<void>;

  /**
   * Calculates the intersection between this relation and the provided dataset. Pure
   * computation — apply it with `set()` and persist with `sync()` / `save()`.
   *
   * @param dataset - dataset to compare
   * @param callback - function to compare models, if not set it is compared by primary key value
   * @returns members present in both sets
   */
  public intersection(dataset: R[], callback?: (a: R, b: R) => boolean): R[] {
    return Dataset.intersection(dataset, callback)([...this], pkColumns(this.TargetModelDescriptor!));
  }

  /**
   * Adds the dataset's members to this relation, skipping members already present ( compared
   * by primary key, or by the callback ). In-memory only — nothing is written until `sync()`,
   * `update()` or `save()`.
   *
   * @param dataset - data to add
   * @param callback - function to compare models, if not set it is compared by primary key value
   */
  public union(dataset: R[], callback?: (a: R, b: R) => boolean): void {
    this.set(Dataset.union(dataset, callback)([...this], pkColumns(this.TargetModelDescriptor!)));
  }

  /**
   * Calculates the symmetric difference between this relation and the dataset — members of
   * this relation that are not in the dataset, plus members of the dataset that are not in
   * this relation. Pure computation — apply it with `set()` and persist with `sync()`.
   *
   * @param dataset - data to compare
   * @param callback - function to compare objects, if none provided - primary key value is used
   */
  public diff(dataset: R[], callback?: (a: R, b: R) => boolean): R[] {
    return Dataset.diff(dataset, callback)([...this], pkColumns(this.TargetModelDescriptor!));
  }

  /**
   * Clears the relation and replaces its members with the new dataset ( or with the result of
   * a `Dataset.diff` / `Dataset.intersection` / `Dataset.union` closure ). In-memory only —
   * persist with `sync()` / `update()` / `save()`.
   *
   * @param obj - replacement data, or a closure receiving the current members and the primary key columns
   */
  public set(obj: R[] | ((data: R[], pKey: string[]) => R[])): void {
    const toPush = _.isFunction(obj) ? obj([...this], pkColumns(this.TargetModelDescriptor!)) : obj;
    this.empty();
    this.push(...toPush);
  }

  /**
   * Populates this relation ( loads all data related to owner of this relation)
   */
  public abstract populate(callback?: (this: ISelectQueryBuilder<R[]> & Q['_queryScopes']) => void): Promise<void>;
}

@NewInstance()
export class SingleRelation<R extends ModelBase, O extends ModelBase = ModelBase> {
  public TargetModelDescriptor: IModelDescriptor | null;

  public Value: R | null | undefined;

  public Populated: boolean = false;

  constructor(protected _owner: O, protected model: Constructor<R> | ForwardRefFunction | null, protected Relation: IRelationDescriptor | null, object?: R) {
    this.TargetModelDescriptor = model ? extractModelDescriptor(model) : null;
    this.Value = object;
  }

  /**
   * Attaches `obj` and persists the owner. One transaction, so the attach and the owner
   * update cannot half-apply. Nested inside a caller's transaction this takes a savepoint.
   */
  public async set(obj: R) {
    await this._owner.driver().transaction(async () => {
      this.attach(obj);
      await this._owner.update();
    });
  }

  /**
   * Points this relation at `obj` and writes the owner's foreign-key column to match: the
   * target's join-column value — its primary key unless `@BelongsTo` names another column
   * ( `Relation.PrimaryKey` ) — or NULL when detaching. No database access.
   *
   * The column is what the snapshot records and what the diff compares, so it has to follow
   * the relation - otherwise a detach would leave column and relation disagreeing and the model
   * dirty forever. An unsaved target has no key yet, so the column holds whatever that empty key
   * reads as ( `undefined`, or `null` once `setDefaults()` has filled it from the column default )
   * until the unit of work inserts the parent and backfills it; `toSql()` reads the same join
   * column off `Value` at write time either way.
   *
   * @param obj - the related model, or null to clear the relation
   */
  public attach(obj: R | null) {
    this.Value = obj;

    const foreignKey = this.Relation?.ForeignKey;
    if (foreignKey) {
      (this._owner as any)[foreignKey] = obj === null ? null : (obj as any)[this.Relation!.PrimaryKey];
    }
  }

  public detach() {
    this.attach(null);
  }

  /**
   * Clears the owner's foreign key, then deletes the related row, in one transaction. In this
   * order, because a foreign key constraint refuses to delete a row the owner still points at.
   * A NOT NULL key cannot be cleared, so there the delete comes first: a constraint that
   * cascades deletes the owner with the related row.
   */
  public async remove() {
    const clearsKey = this._owner.ModelDescriptor?.Columns.find((c) => c.Name === this.Relation?.ForeignKey)?.Nullable;

    await this._owner.driver().transaction(async () => {
      const val = this.Value;
      this.detach();
      if (clearsKey) await this._owner.update();
      await val?.destroy();
      if (!clearsKey) await this._owner.update();
    });
  }

  /**
   * Loads the model this relation points at.
   *
   * Queries the target table directly, filtered on the column the relation declares as its
   * join key ( `Relation.PrimaryKey` ) — the same column `BelongsToRelation.compile()` joins
   * on for the eager path. It is *not* the target model's own primary key: `@BelongsTo`
   * accepts an explicit third argument for exactly this case, and the two only coincide
   * because the decorator defaults one from the other, which is why filtering on the target
   * PK went unnoticed.
   *
   * @param callback - optional callback applied to the target query
   */
  public async populate(callback?: (this: SelectQueryBuilder<this>) => void): Promise<void> {
    const key: unknown = Reflect.get(this._owner, this.Relation!.ForeignKey);
    const relColumn = this._owner.ModelDescriptor?.Columns.find((c) => c.Name === this.Relation!.ForeignKey);
    // Without a key the query has no condition and would load the target table's first row.
    if (key === undefined || key === null) {
      if (!relColumn?.Nullable) {
        throw new InvalidOperation(`cannot populate ${this.Relation!.Name} of ${this._owner.constructor.name}: its ${this.Relation!.ForeignKey} is not set`);
      }
      // A null Value reads as a detach when the row is written, so only a stored NULL gives null: an undefined key is
      // not known (a select that left the column out), and save() must not clear the stored link.
      this.Value = key === null ? null : undefined;
      this.Populated = true;
      this._owner.snapshotRelation(this.Relation!.Name);
      return;
    }

    const query = createQuery(this.Relation!.TargetModel, SelectQueryBuilder<ModelBase>).query;
    const targetDescriptor = extractModelDescriptor(this.Relation!.TargetModel);
    const joinColumn = this.Relation!.PrimaryKey || targetDescriptor!.PrimaryKey[0];

    whereOwnerKey(query, (q) => {
      q.where({ [joinColumn]: key });
    });

    if (callback) {
      callback.apply(query);
    }

    if (relColumn?.Nullable) {
      this.Value = await query.first();
    } else {
      this.Value = await query.firstOrFail();
    }
    this.Populated = true;
    this._owner.snapshotRelation(this.Relation!.Name);
  }
}

export class ManyQueryRelationList<R extends ModelBase, O extends ModelBase> extends Relation<R, O, typeof ModelBase<R>> {
  public remove(_compare: (a: R) => boolean): R[];
  public remove(_obj: R | R[]): R[];
  public remove(_obj: unknown): R[] {
    throw new OrmException('Query relations cannot be removed. This relation is used only for query purposes and it is always populated.');
  }
  public sync(): Promise<void> {
    throw new OrmException('Query relations cannot be synced. This relation is used only for query purposes and it is always populated.');
  }
  public update(): Promise<void> {
    throw new OrmException('Query relations cannot be updated. This relation is used only for query purposes and it is always populated.');
  }
  public intersection(_dataset: R[], _callback?: (a: R, b: R) => boolean): R[] {
    throw new OrmException('Query relations cannot be intersected. This relation is used only for query purposes and it is always populated.');
  }
  public union(_dataset: R[], _callback?: (a: R, b: R) => boolean): void {
    throw new OrmException('Query relations cannot be unioned. This relation is used only for query purposes and it is always populated.');
  }
  public diff(_dataset: R[], _callback?: (a: R, b: R) => boolean): R[] {
    throw new OrmException('Query relations cannot be diffed. This relation is used only for query purposes and it is always populated.');
  }
  public set(_obj: R[] | ((data: R[], pKey: string[]) => R[])): void {
    throw new OrmException('Query relations cannot be set. This relation is used only for query purposes and it is always populated.');
  }
  public populate(_callback?: (this: ISelectQueryBuilder<R[]> & QueryScope) => void): Promise<void> {
    throw new OrmException('Query relations cannot be populated. This relation is used only for query purposes and it is always populated.');
  }
  constructor(owner: O, relation: IRelationDescriptor, objects?: R[]) {
    super(owner, relation, objects);
    this.Populated = true;
  }
}

export class SingleQueryRelation<R extends ModelBase, O extends ModelBase = ModelBase> extends SingleRelation<R, O> {
  constructor(owner: O, object: R) {
    super(owner, null, null, object as R);
    this.Populated = true;
  }
}

@NewInstance()
export class ManyToManyRelationList<T extends ModelBase, O extends ModelBase> extends Relation<T, O, typeof ModelBase<T>> {

  protected junctionModelDescriptor: IModelDescriptor | null;

  /**
   * Junction rows by member instance, the source of truth for links. Kept here rather than on the target: one target
   * instance can sit in several owners' lists, each linked by its own junction row. `populate()` also sets a member's
   * `@JunctionTable()` property, as a convenience.
   */
  protected junctions = new Map<T, ModelBase>();

  constructor(owner: O, relation: IRelationDescriptor, objects?: T[]) {
    super(owner, relation, objects);

    if (relation.JunctionModel) {
      this.junctionModelDescriptor = extractModelDescriptor(this.Relation.JunctionModel);
    }
  }

  /**
   * Adds a member, optionally with the junction row's own columns ( a junction model, or plain
   * data it is built from ). `save()` writes them with the link; the two key columns are always
   * the relation's.
   */
  public add(member: T, junction?: ModelBase | object): void {
    this.push(member);

    if (junction === undefined) {
      return;
    }

    const JunctionModel = this.Relation.JunctionModel;
    if (!JunctionModel) {
      throw new OrmException(`manyToMany relation ${this.Relation.Name} has no junction model`);
    }

    this.junctions.set(member, junction instanceof JunctionModel ? junction : new JunctionModel(junction));
  }

  public junction<J extends ModelBase = ModelBase>(member: T): J | undefined {
    return this.junctions.get(member) as J | undefined;
  }

  /**
   * A statement on the junction model, run on this relation's connection so it joins the transaction of `sync()` /
   * `update()`, and qualified with the database of the junction model's own connection (its `Options.Database`).
   */
  protected junctionQuery<B extends QueryBuilder>(builder: Class<B>): ResolveResult<B> {
    return createQuery(this.Relation.JunctionModel!, builder, true, this.Driver).query;
  }

  /**
  * Deletes from db data that are not in relation
  *
  * @param data relation data
  * @returns
  */
  protected async _dbDiff(data: T[], callback?: (this: IRelationSyncStatement) => void) {
    // A junction table carries exactly ONE foreign key column per side, so it cannot address
    // a composite target key. Fail loudly rather than delete the wrong rows.
    if (isCompositePk(this.TargetModelDescriptor!)) {
      throw new OrmException(`many-to-many relation ${this.Relation.Name} targets ${this.TargetModelDescriptor!.Name}, which has a composite primary key; a junction table carries one foreign key column per side and cannot address it`);
    }

    // A member without its join value is refused here: left out of the keep-list, its link would be deleted.
    const kept = [...data].map((x) => linkKeyOf(this.Relation, this.Owner, x));

    const query = this.ownStatement(this.junctionQuery(DeleteQueryBuilder<unknown>)).where(this.Relation.JunctionModelSourceModelFKey_Name!, this.OwnerJoinValue);
    if (kept.length !== 0) {
      query.whereNotIn(this.Relation.JunctionModelTargetModelFKey_Name!, kept);
    }

    applySyncCallback(query, callback);
    await query;
  }

  /**
    *  Synchronizes relation data to db
    *  Deletes from db entries that are not in relation and adds entries that are not in db
    *  Sets foreign key to relational data
    *
    *  The junction inserts and the orphan delete share one transaction. Nested inside a caller's
    *  transaction this takes a savepoint.
    *
    * @param callback - applied, with the builder as `this`, to the orphan delete of junction rows before it runs
    */
  public async sync(callback?: (this: IRelationSyncStatement) => void) {
    this.assertOwnerKey('sync');
    await this.write(async () => {
      await this._update();
      await this._dbDiff(this, callback);
    });
    this.Owner.snapshotRelation(this.Relation.Name);
  }

  /**
   * Adds missing rows to the database without deleting anything: unsaved members are
   * inserted, unless their key names a stored row, and members without a junction row get one.
   * Existing junction rows are left untouched.
   */
  public async update() {
    this.assertOwnerKey('update');
    await this.write(() => this._update());
    this.addMembersToBaseline();
  }

  /**
   * Finds the junction model's relation pointing at `model`, by constructor identity — the
   * junction's PROPERTY name is the author's choice ( `Order`, `Tag`, … ) and has nothing to
   * do with the target class name.
   */
  protected junctionRelationFor(model: Constructor<ModelBase> | ForwardRefFunction): IRelationDescriptor {
    const relations = Array.from(this.junctionModelDescriptor?.Relations.values() ?? []);
    const found = relations.find((r) => r.TargetModel === model);

    if (!found) {
      throw new OrmException(`junction model ${this.junctionModelDescriptor?.Name} of relation ${this.Relation.Name} declares no relation targeting ${(model as any)?.name}; add a @BelongsTo for it`);
    }

    return found;
  }

  /**
   * The write itself, without a transaction of its own, so `sync()` can share one.
   *
   * Unsaved members are inserted first — a junction row written for a model with no primary
   * key would carry a NULL foreign key. Members that already have a junction row are skipped:
   * the junction's own primary key is auto-generated, so re-inserting the pair would DUPLICATE
   * the link.
   */
  protected async _update() {
    // before the read of existing links, whose where() on a junction key column the model does not know fails with a misleading message
    refuseWriteOfMissingTable(this.junctionModelDescriptor!);

    // Soft-deleted and archived junction rows count as links too, so they are not inserted a second time.
    const existingQuery = this.ownStatement(this.junctionQuery(SelectQueryBuilder<unknown>)).withDeleted().withArchived().onPrimary().where(this.Relation.JunctionModelSourceModelFKey_Name!, this.OwnerJoinValue);
    const existingRows = (await existingQuery.asRaw<Record<string, unknown>[]>()) ?? [];
    const linked = new Set<unknown>(existingRows.map((r) => hydratedValue(this.junctionModelDescriptor!, this.Relation.JunctionModelTargetModelFKey_Name!, r)).filter((v) => v !== null && v !== undefined));

    // A plain insert, not an upsert: @spinajs/tenancy-orm refuses an upsert inside a tenant.
    for (const f of this) {
      if (f.IsNew && !(await this.isReference(f))) {
        await f.insert();
      }

      const key = linkKeyOf(this.Relation, this.Owner, f);
      if (!linked.has(key)) {
        await this.insertLink(f);
        linked.add(key);
      }
    }
  }

  /** Whether the key of a new member names a stored row: such a member only says which row to link, and the row is not written. */
  protected async isReference(member: T): Promise<boolean> {
    const descriptor = this.TargetModelDescriptor!;
    if (!hasKey(member, descriptor)) {
      return false;
    }

    // Deleted and archived rows count too, an insert would fail on their key.
    const query = this.ownStatement(createQuery(this.Relation.TargetModel, SelectQueryBuilder<unknown>).query).withDeleted().withArchived().onPrimary();
    wherePk(query, descriptor, pkValueOf(member, descriptor));
    const rows = (await query.select(pkColumns(descriptor)[0]).asRaw<unknown[]>()) ?? [];
    return rows.length > 0;
  }

  /**
   * A plain insert, not an upsert: the read of existing links found none for the member. A pair
   * linked by a concurrent transaction in between fails on a unique index of the junction table.
   */
  protected async insertLink(member: T): Promise<void> {
    const descriptor = this.junctionModelDescriptor!;
    const columns = { sourceColumn: this.Relation.JunctionModelSourceModelFKey_Name!, targetColumn: this.Relation.JunctionModelTargetModelFKey_Name! };
    const link = { ownerKey: this.OwnerJoinValue as unknown, targetKey: linkKeyOf(this.Relation, this.Owner, member), junction: this.junctions.get(member) };

    const undoVersion = link.junction ? this.prepareJunction(link.junction, member) : () => undefined;
    const row = link.junction ? junctionRow(descriptor, columns, link) : this.constructedLinkRow(columns, link);

    const query = this.junctionQuery(InsertQueryBuilder);
    const needsKeyBack = link.junction !== undefined && autoKeyColumns(descriptor).length !== 0;
    if (needsKeyBack && query.Driver.supportedFeatures().insertReturning) {
      query.returning(pkColumns(descriptor));
    }

    const response: unknown = await query.values(row).catch((err: unknown) => {
      undoVersion();
      throw err;
    });

    if (link.junction) {
      // A connection that reports no key leaves the junction with the key it had, none for a new one, as `ModelBase.insert()` does.
      const key = needsKeyBack ? query.Container.resolve(ServerResponseMapper).insertedKeys(response, query)?.[0] : undefined;
      if (key !== undefined) {
        setPkValue(link.junction, descriptor, hydratedKey(descriptor, key));
      }
      settleJunction(link.junction, columns, link);
    }
  }

  /**
   * What `ModelBase.insert()` does to a model before it serialises it, the upsert left out: client-side keys, the
   * assigned-key check, the junction's relations to both sides where it declares them, the version start. Returns the
   * undo of the version start.
   */
  protected prepareJunction(junction: ModelBase, member: T): () => void {
    const descriptor = this.junctionModelDescriptor!;
    generateClientSideKeys(junction, descriptor);
    assertAssignedKeys(junction, descriptor);

    // By column, not by class: the two sides of a self-referencing junction target one class.
    const sides: Array<[string, ModelBase]> = [
      [this.Relation.JunctionModelSourceModelFKey_Name!, this.Owner],
      [this.Relation.JunctionModelTargetModelFKey_Name!, member],
    ];
    for (const [column, target] of sides) {
      const relation = Array.from(descriptor.Relations.values()).find((r) => r.Type === RelationType.One && r.ForeignKey === column);
      const single: unknown = relation ? Reflect.get(junction, relation.Name) : undefined;
      if (single instanceof SingleRelation) {
        single.Value = target;
      }
    }

    return startVersion(junction);
  }

  /** Unlike `save()`, which writes the two keys alone, a link without junction data gets what a new junction model is constructed with. */
  protected constructedLinkRow(columns: IJunctionColumns, link: IJunctionLink): Record<string, unknown> {
    const descriptor = this.junctionModelDescriptor!;
    const fresh = new this.Relation.JunctionModel!();
    assertAssignedKeys(fresh, descriptor);

    const row = { ...constructedJunctionColumns(fresh, descriptor, columns), ...junctionRow(descriptor, columns, link) };
    startVersionOf(descriptor, row, true);
    return row;
  }

  public async populate<Q extends typeof ModelBase>(callback?: (this: ISelectQueryBuilder<T[]> & Q['_queryScopes']) => void) {
    // Resolved by constructor, not by `TargetModel.name` — the junction's property name is
    // unrelated to the target class name, and class names do not survive minification.
    const targetModelRelation = this.junctionRelationFor(this.Relation.TargetModel);

    // `<fk> IS NULL` would load every link of no owner as this owner's
    const joinValue: unknown = this.OwnerJoinValue;
    if (joinValue === null || joinValue === undefined) {
      this.length = 0;
      this.junctions.clear();
      this.Populated = true;
      this.Owner.snapshotRelation(this.Relation.Name);
      return;
    }

    const query = (this.Relation.JunctionModel as any).where((this as any).Relation.JunctionModelSourceModelFKey_Name, this.OwnerJoinValue).populate(
      this.Relation.TargetModel, callback
    )

    const result = await query;

    if (result) {
      this.length = 0;
      this.junctions.clear();

      for (const row of result as ModelBase[]) {
        const member = (row as any)[targetModelRelation.Name].Value as T | null | undefined;

        // A junction row whose target row no longer exists resolves to a null Value — skip it
        // rather than push null into the member list.
        if (member !== null && member !== undefined) {
          this.add(member, row);
          setJunctionProperties(member, row);
        }
      }
    }

    this.Populated = true;
    this.Owner.snapshotRelation(this.Relation.Name);
  }
}

function hasKey(model: ModelBase, descriptor: IModelDescriptor): boolean {
  const key: unknown = pkValueOf(model, descriptor);
  return Array.isArray(key) ? key.every((p) => p !== null && p !== undefined) : key !== null && key !== undefined;
}

@NewInstance()
export class OneToManyRelationList<T extends ModelBase, O extends ModelBase> extends Relation<T, O, typeof ModelBase<T>> {
  /**
   * Deletes from db data that are not in relation
   *
   * @param data relation data
   * @returns
   */
  protected async _dbDiff(data: T[], callback?: (this: IRelationSyncStatement) => void) {
    const keys = pkColumns(this.TargetModelDescriptor!);
    const toKeep = data.filter((x) => hasKey(x, this.TargetModelDescriptor!)).map((x) => pkValueOf(x, this.TargetModelDescriptor!) as unknown);

    // A `@SoftDelete` target is never hard-deleted — the same degradation
    // `SubjectExecutor.effectivePolicy` applies to orphans on the save() path. The stamp goes
    // through a model-aware builder so the DateTime passes the column's converter.
    const softDeleteColumn = this.TargetModelDescriptor!.SoftDelete?.DeletedAt;
    const query = softDeleteColumn
      ? this.ownStatement(createQuery(this.Relation.TargetModel, UpdateQueryBuilder<unknown>).query).update({ [softDeleteColumn]: DateTime.utc() })
      : this.ownStatement(createQuery(this.Relation.TargetModel, DeleteQueryBuilder<unknown>).query);
    query.where(this.Relation.ForeignKey, this.OwnerJoinValue);
    if (softDeleteColumn) {
      // Rows stamped by an earlier sync keep their original deletion time.
      query.whereNull(softDeleteColumn);
    }

    // the rows of the members that stay
    if (toKeep.length !== 0 && keys.length !== 0) {
      whereNotAnyPk(query, this.TargetModelDescriptor!, toKeep);
    }

    applySyncCallback(query, callback);
    await query;
  }

  /**
   * Populates this relation ( loads all data related to owner of this relation)
   *
   * Pushes the rows into THIS list rather than routing through `Owner.attach()`: attach flags
   * the owner dirty ( a read must not create unsaved changes ), feeds every sibling relation
   * with the same target model, and drops discriminated subclass rows because their
   * constructor is not the declared target. Only attach's back-reference wiring is kept.
   */
  public async populate<Q extends typeof ModelBase>(callback?: (this: ISelectQueryBuilder<T[]> & Q['_queryScopes']) => void): Promise<void> {
    // `<fk> IS NULL` would load every row of no owner as this owner's
    const joinValue: unknown = this.OwnerJoinValue;
    if (joinValue === null || joinValue === undefined) {
      this.length = 0;
      this.Populated = true;
      this.Owner.snapshotRelation(this.Relation.Name);
      return;
    }

    const { query } = createQuery(this.Relation.TargetModel, SelectQueryBuilder<T[]>);
    query.select('*');
    whereOwnerKey(query, (q) => {
      q.where(this.Relation.ForeignKey, joinValue);
    });
    if (callback) {
      callback.apply(query);
    }
    const result = await query;

    if (result) {
      this.length = 0;

      result.forEach((r: ModelBase) => {
        // Set the child's back-reference to this owner, when the child declares one.
        const backRef = [...(r.ModelDescriptor?.Relations.entries() ?? [])].find((e) => e[1].ForeignKey === this.Relation.ForeignKey);
        if (backRef) {
          ((r as any)[backRef[0]] as SingleRelation<ModelBase>).Value = this.Owner;
        }

        this.push(r as T);
      });
    }

    this.Populated = true;
    this.Owner.snapshotRelation(this.Relation.Name);
  }

  /**
   *  Synchronizes relation data to db
   *  Deletes from db entries that are not in relation and adds entries that are not in db
   *  Sets foreign key to relational data
   *
   *  Inserts or updates models that are dirty only.
   *
   *  The whole synchronization is one transaction: the orphan delete used to run as an
   *  independent statement, so a throw between it and the writes left the database
   *  inconsistent with the in-memory graph. Nested inside a caller's transaction this takes
   *  a savepoint rather than opening a second one.
   *
   * @param callback - applied, with the builder as `this`, to the orphan delete ( the soft-delete stamp for a
   *        `@SoftDelete` target ) before it runs
   */
  public async sync(callback?: (this: IRelationSyncStatement) => void) {
    this.assertOwnerKey('sync');
    await this.write(async () => {
      await this._update();
      await this._dbDiff(this, callback);
    });
    this.Owner.snapshotRelation(this.Relation.Name);
  }

  /**
   * Updates or ads data to relation
   * It will not delete data from db that are not in relation. It will only update or insert new data.
   * Only dirty models are updated.
   */
  public async update() {
    this.assertOwnerKey('update');
    await this.write(() => this._update());
    this.addMembersToBaseline();
  }

  /** The write itself, without a transaction of its own, so `sync()` can share one. */
  protected async _update() {
    // Assign foreign keys BEFORE computing the dirty set. A child re-parented to
    // this owner needs its FK rewritten and persisted; if we snapshot `dirty`
    // first, a previously-clean child keeps its old FK in the DB and a following
    // sync() can delete it as "not belonging" to the new owner.
    this.forEach((d) => {
      leaveStoredOwner(d, this.Relation, this.Owner);
      (d as any)[this.Relation.ForeignKey] = this.OwnerJoinValue;
    });

    // A fresh model ( never in the database ) is dirty by definition; a loaded one is dirty when
    // the key assignment above - or any other write - moved it away from its snapshot.
    const dirty = this.filter((x) => x.IsDirty);

    // A loaded member writes only what changed and a new one without a key is a plain insert: neither is an upsert,
    // which @spinajs/tenancy-orm refuses inside a tenant. A new member that carries a key may name an existing row, so
    // it stays an upsert.
    for (const f of dirty) {
      if (!f.IsNew) await f.update();
      else if (hasKey(f, this.TargetModelDescriptor!)) {
        await this.refuseRowOfAnotherOwner(f);
        await f.insert(InsertBehaviour.InsertOrUpdate);
      } else await f.insert();
    }
  }

  /** Throws when the key of a new member names a stored row of another owner: the upsert would overwrite and move it. */
  protected async refuseRowOfAnotherOwner(member: T): Promise<void> {
    const descriptor = this.TargetModelDescriptor!;
    const { ForeignKey, Name } = this.Relation;

    // Deleted and archived rows count too, an upsert moves them as well. A NULL foreign key is not "another owner": `!=` leaves it out.
    const query = this.ownStatement(createQuery(this.Relation.TargetModel, SelectQueryBuilder<unknown>).query).withDeleted().withArchived().onPrimary().where(ForeignKey, '!=', this.OwnerJoinValue);
    wherePk(query, descriptor, pkValueOf(member, descriptor));
    const rows = (await query.select(ForeignKey).asRaw<unknown[]>()) ?? [];
    if (rows.length > 0) {
      throw new OrmException(`relation ${Name} of ${this.Owner.constructor.name}: ${descriptor.Name} ${String(pkValueOf(member, descriptor))} belongs to another owner; load it and add the loaded model to move it`);
    }
  }

}
