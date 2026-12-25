/* eslint-disable prettier/prettier */
import { DateTime } from 'luxon';
import _ from 'lodash';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { createQuery, DeleteQueryBuilder, InsertQueryBuilder, RawQuery, UpdateQueryBuilder } from './builders.js';
import type { QueryBuilder } from './builders.js';
import { columnToDb, hydratedKey } from './column-values.js';
import { extractModelDescriptor } from './descriptor.js';
import { junctionRow, settleJunction } from './junction-rows.js';
import { rowHooks, settleUpdate } from './model-hook-runner.js';
import { modelDriver } from './model-driver.js';
import type { OrmDriver } from './driver.js';
import { ORM_CONNECTION } from './tokens.js';
import { OrmException } from './exceptions.js';
import { OrphanPolicy, RelationType, ServerResponseMapper } from './interfaces.js';
import type { ISaveOptions, ISaveResult } from './interfaces.js';
import type { ModelBase } from './model.js';
import { assertAssignedKeys, generateClientSideKeys, pkColumns, pkGeneration, setPkValue, whereAnyPk, wherePk } from './primary-keys.js';
import { assertUpdateKey, insertValues, missingKeyColumns, updateValues } from './relation-keys.js';
import { quoterOf } from './quoting.js';
import type { ISortedPlan } from './subject-sorter.js';
import { settleVersion, startVersion, versionLock, whereVersion, withVersion } from './versioning.js';
import type { IJunctionDelta, IOrphanDelta, IPendingForeignKey, Subject } from './subject.js';
import { keyWriteHints, modelWriteHints } from './write-hints.js';

/** Rows per batched statement when the caller does not say. */
export const DEFAULT_SAVE_CHUNK = 100;

/**
 * Runs a sorted plan.
 *
 * Every statement is built through `createQuery`, so table naming, schema qualification and
 * identifier escaping are the same as on the ActiveRecord paths. No connection is threaded by
 * hand: `OrmDriver.transaction()` carries it in `AsyncLocalStorage` and the builders resolved
 * from that driver pick it up automatically.
 *
 * The executor does **not** open the transaction — `UnitOfWork` does — so that a caller can
 * drive it directly in a test and so that nested saves inside one transaction fold into
 * savepoints rather than each opening their own.
 */
export class SubjectExecutor {
  /**
   * @param root - the connection the save's transaction is on. A model of another connection on
   *        the same server is written through it, so the whole graph shares that transaction.
   */
  constructor(protected options: ISaveOptions, protected root?: OrmDriver) {}

  protected query<T extends QueryBuilder>(model: Class<any>, builder: Class<T>) {
    const own = DI.resolve(ORM_CONNECTION, [extractModelDescriptor(model)?.Connection, model]);
    return createQuery(model, builder, true, this.root && own !== this.root ? this.root : undefined);
  }

  /** The connection `query()` writes `model` through. */
  protected driverOf(model: Class<any>): OrmDriver {
    const own = modelDriver(model as typeof ModelBase);
    return this.root && own !== this.root ? this.root : own;
  }

  public async execute(plan: ISortedPlan): Promise<ISaveResult> {
    const result: ISaveResult = {
      Inserted: 0,
      Updated: 0,
      Deleted: 0,
      SoftDeleted: 0,
      JunctionInserted: 0,
      JunctionUpdated: 0,
      JunctionDeleted: 0,
    };

    await this.runInserts(plan, result);
    await this.runUpdates(plan, result);
    await this.runJunctions(plan, result);
    await this.runOrphans(plan, result);

    return result;
  }

  /**
   * Inserts every insert subject in the order the sorter produced, reading each generated key
   * back before moving on so the next subject's foreign keys can be resolved.
   *
   * One statement per row, deliberately, and NOT subject to `options.chunk`: a batched
   * multi-row INSERT returns keys only where the connection's `ServerResponseMapper.insertedKeys`
   * can report them, and a subject's key is needed by the very next subject in
   * the order. Batching here is a real feature — it has to carry the per-dialect key-backfill
   * rules with it — not something to fold into the chunking used for junction and orphan rows.
   */
  protected async runInserts(plan: ISortedPlan, result: ISaveResult): Promise<void> {
    for (const subject of plan.Inserts) {
      await this.insertOne(subject);
      result.Inserted += 1;
    }
  }

  /**
   * One INSERT, with the key read back.
   *
   * Mirrors `ModelBase.insert()`'s key handling rather than inventing a second one: client-side
   * keys are generated first, `assigned` keys are asserted before anything touches the database,
   * and RETURNING is requested when an `auto` key needs to come back and the dialect supports it.
   */
  protected async insertOne(subject: Subject): Promise<void> {
    const descriptor = subject.Descriptor;
    const model: any = subject.Model;

    const hooks = rowHooks('insert', 'unit-of-work', this.driverOf(subject.Model.constructor), [subject.Model]);
    // Before the key checks and the conversion, as in ModelBase.insert(): a hook may supply either.
    await hooks?.before();

    // Both run BEFORE the query is built, so an `assigned` key that was never supplied fails
    // without touching the database.
    generateClientSideKeys(model, descriptor);
    assertAssignedKeys(model, descriptor);
    startVersion(model);

    const { query, container } = this.query(model.constructor, InsertQueryBuilder);
    query.Context.instanceWrite = true;
    const mapper = container.resolve(ServerResponseMapper);

    const needsKeyBack = pkColumns(descriptor).some((c) => pkGeneration(descriptor, c) === 'auto');
    if (needsKeyBack && query.Driver.supportedFeatures().insertReturning) {
      query.returning(pkColumns(descriptor));
    }

    const response: unknown = await query.values(this.insertPayload(subject));

    this.backfillKey(subject, needsKeyBack ? mapper.insertedKeys(response, query)?.[0] : undefined, needsKeyBack);

    subject.Model.takeSnapshot();
    hooks?.confirmInsert(subject.Model, response, mapper);
    await hooks?.after();
  }

  /**
   * Runs every update, including the follow-up updates that carry deferred self-referencing
   * foreign keys.
   *
   * A subject whose payload comes out empty emits nothing. This is the single place that
   * decides whether a row actually changed: pending foreign keys are written onto the model
   * first and `changeSet()` is read afterwards, so a re-parented child that was clean
   * when the subjects were built is caught here and nowhere else.
   */
  protected async runUpdates(plan: ISortedPlan, result: ISaveResult): Promise<void> {
    for (const subject of plan.Updates) {
      let payload = this.updatePayload(subject);
      if (payload === null) {
        continue;
      }

      assertUpdateKey(subject.Descriptor, subject.Model);

      const hooks = rowHooks('update', 'unit-of-work', this.driverOf(subject.Model.constructor), [subject.Model]);
      let heldChange: string | undefined;
      if (hooks !== undefined) {
        await hooks.before();
        const held = hooks.heldColumns(subject.Model);
        [heldChange] = held;
        // A column a hook changed is written too.
        payload = this.updatePayload(subject, held);
      }

      const lock = versionLock(subject.Model);
      const values = payload === null ? {} : withVersion(lock, payload);
      const empty = Object.keys(values).length === 0;
      if (!empty || heldChange !== undefined) {
        const { query } = this.query(subject.Model.constructor, UpdateQueryBuilder);
        // A statement that changes nothing still asks the query middlewares whether the caller may write this row.
        const kept = empty ? heldChange : undefined;
        if (kept !== undefined) {
          Reflect.set(values, kept, RawQuery.create(quoterOf(query).quote(kept)));
        }
        query.Context.instanceWrite = true;
        const update = query.update(values);
        query.Context.writeHints = modelWriteHints(subject.Model, kept === undefined ? subject.ChangedColumns : []);
        wherePk(update, subject.Descriptor, subject.Model.PrimaryKeyValue);
        whereVersion(lock, update);
        const updateResult = await update;
        settleVersion(lock, updateResult, subject.Model);

        const written = settleUpdate(hooks, subject.Model, updateResult, kept !== undefined && subject.ChangedColumns.length !== 0);
        if (written === true || (written === undefined && heldChange === undefined)) {
          result.Updated += 1;
        }
      }

      await hooks?.after();
    }
  }

  /**
   * The column payload for one UPDATE, or `null` when there is nothing to write.
   *
   * The primary key columns are excluded: writing them is a no-op at best and, for a model
   * whose key column differs from its snapshot for any other reason, a silent identity change.
   *
   * @param subject - an update subject, or an insert subject with deferred foreign keys
   * @param held - columns a hook stores itself, left out of the payload
   */
  protected updatePayload(subject: Subject, held?: ReadonlySet<string>): Record<string, unknown> | null {
    // Resolve every foreign key onto the model first, so the diff below sees them. The join
    // column is read, not `PrimaryKeyValue` — a relation decides its foreign key from
    // `Relation.PrimaryKey`, and writing the numeric key here would baseline a value the
    // statement never wrote and leave the model dirty after a successful save.
    for (const fk of subject.PendingForeignKeys) {
      (subject.Model as any)[fk.Column] = this.pendingKey(subject, fk, 'update');
    }
    for (const fk of subject.DeferredForeignKeys) {
      (subject.Model as any)[fk.Column] = (fk.Target as any)[fk.JoinColumn];
    }

    const keyColumns = pkColumns(subject.Descriptor);
    const pending = subject.Model.changeSet()
      .map((c) => c.Column)
      .filter((c) => !keyColumns.includes(c) && c !== subject.Descriptor.VersionColumn);
    if (pending.length === 0) {
      return null;
    }
    const changed = held === undefined ? pending : pending.filter((c) => !held.has(c));

    const updatedAt = subject.Descriptor.Timestamps?.UpdatedAt;
    if (updatedAt) {
      (subject.Model as any)[updatedAt] = DateTime.utc();
      if (!changed.includes(updatedAt)) {
        changed.push(updatedAt);
      }
    }

    subject.ChangedColumns = changed;

    return changed.length === 0 ? {} : updateValues(subject.Model, changed);
  }

  /**
   * The column payload for one INSERT.
   *
   * Starts from the model's own serialization, drops every column whose foreign key is
   * deferred to a follow-up UPDATE, then writes every pending foreign key from its target's
   * now-known join column. The overwrite matters: `StandardModelToSqlConverter` already wrote
   * that column from the relation object, and for a target inserted moments ago that value was
   * `undefined` when the model was serialized.
   *
   * The pending keys go onto the model before it is serialized too: a key column no relation on
   * the child manages ( a hasMany's foreign key without a back-reference ) is validated there, and
   * a NOT NULL one would fail as missing.
   */
  protected insertPayload(subject: Subject): Record<string, unknown> {
    const pending = subject.PendingForeignKeys.map((fk) => ({ column: fk.Column, value: this.pendingKey(subject, fk, 'insert') }));
    for (const { column, value } of pending) {
      (subject.Model as any)[column] = value;
    }

    const payload = insertValues(subject.Model);

    for (const fk of subject.DeferredForeignKeys) {
      // eslint-disable-next-line security/detect-object-injection
      delete payload[fk.Column];
    }

    for (const { column, value } of pending) {
      // eslint-disable-next-line security/detect-object-injection
      payload[column] = columnToDb(subject.Descriptor, column, value, subject.Model);
    }

    return payload;
  }

  /**
   * The owner's key a pending foreign key takes, refused when it is missing: the row would point at no owner. The
   * message names the owner's hasMany when it declares one, else this model's belongsTo.
   */
  protected pendingKey(subject: Subject, fk: IPendingForeignKey, write: string): unknown {
    const value: unknown = Reflect.get(fk.Target, fk.JoinColumn);
    if (value !== null && value !== undefined) {
      return value;
    }

    const owned = [...(fk.Target.ModelDescriptor?.Relations ?? [])].find(([, r]) => r.Type === RelationType.Many && r.ForeignKey === fk.Column && r.TargetModel === subject.Model.constructor);
    const declared = [...subject.Descriptor.Relations].find(([, r]) => r.Type === RelationType.One && r.ForeignKey === fk.Column);
    const [relation, owner] = owned ? [owned[0], fk.Target.constructor.name] : [declared?.[0] ?? fk.Column, subject.Model.constructor.name];
    throw new OrmException(`${write} of relation ${relation} of ${owner} needs the owner's key value (${fk.Column})`);
  }

  /**
   * Writes a generated key onto the model.
   *
   * Uses `setPkValue` — the primary-keys helper that assigns the key columns and nothing else —
   * rather than the `PrimaryKeyValue` setter, whose `RelationType.One` branch also writes the
   * new key onto the owner's `SingleRelation` wrapper, which persists nothing. The executor
   * resolves foreign keys itself and does not want that side effect.
   *
   * A key the caller already supplied ( uuid / assigned strategies ) is never overwritten. A key the
   * database generated arrives in the driver's form and goes onto the model in the form a read gives.
   */
  protected backfillKey(subject: Subject, key: Record<string, unknown> | undefined, needsKeyBack: boolean): void {
    const descriptor = subject.Descriptor;

    const keys = pkColumns(descriptor);
    if (keys.length === 0 || missingKeyColumns(subject.Model, keys).length === 0) {
      return;
    }

    if (key !== undefined) {
      setPkValue(subject.Model, descriptor, hydratedKey(descriptor, key));
      return;
    }

    // The next subjects resolve their foreign keys from this key; going on without it writes them wrong.
    if (needsKeyBack) {
      throw new OrmException(`insert of ${subject.Identity} returned no generated key and the model set none itself`);
    }
  }

  /**
   * Creates, updates and destroys junction rows.
   *
   * Rows are written column-first ( `junctionRow`, shared with `ManyToManyRelationList.update()` )
   * rather than through the junction model's `insert()`, so a junction model is not required to
   * declare `@BelongsTo` on both sides. A junction model the relation holds for a member still
   * supplies the row's own columns, through its `toSql()`.
   *
   * Inserts run before deletes so that re-linking the same pair inside one save cannot
   * momentarily violate a unique constraint on the junction table in the other order.
   */
  protected async runJunctions(plan: ISortedPlan, result: ISaveResult): Promise<void> {
    for (const delta of plan.Junctions) {
      await this.insertJunctionRows(delta, result);
      await this.updateJunctionRows(delta, result);
      await this.deleteJunctionRows(delta, result);
    }
  }

  protected junctionColumns(delta: IJunctionDelta): { sourceColumn: string; targetColumn: string } {
    const sourceColumn = delta.Descriptor.JunctionModelSourceModelFKey_Name;
    const targetColumn = delta.Descriptor.JunctionModelTargetModelFKey_Name;

    if (!sourceColumn || !targetColumn) {
      throw new OrmException(`manyToMany relation ${delta.Descriptor.Name} has no junction foreign-key column names`);
    }

    return { sourceColumn, targetColumn };
  }

  protected async insertJunctionRows(delta: IJunctionDelta, result: ISaveResult): Promise<void> {
    if (delta.Added.length === 0) {
      return;
    }

    this.assertJunctionOwnerKey(delta, 'insert', this.junctionColumns(delta).sourceColumn);
    const columns = this.junctionColumns(delta);
    const links = delta.Added.map((target) => ({ ownerKey: delta.Owner.PrimaryKeyValue, targetKey: target.PrimaryKeyValue, junction: delta.Junctions.get(target) }));
    const rows = links.map((link) => junctionRow(delta.JunctionDescriptor, columns, link));

    // `values()` takes the union of the rows' columns and binds undefined where a row lacks one,
    // so rows with different columns go in separate statements.
    for (const group of _.values(_.groupBy(rows, (row) => Object.keys(row).sort().join(',')))) {
      for (const batch of this.chunked(group)) {
        const { query } = this.query(delta.Descriptor.JunctionModel!, InsertQueryBuilder);
        await query.values(batch);

        result.JunctionInserted += batch.length;
      }
    }

    for (const link of links) {
      if (link.junction) {
        settleJunction(link.junction, columns, link);
      }
    }
  }

  /**
   * Writes the changed columns of kept links' junction rows - by the junction's own key when it
   * has one, by the pair otherwise.
   */
  protected async updateJunctionRows(delta: IJunctionDelta, result: ISaveResult): Promise<void> {
    if (delta.Changed.length === 0) {
      return;
    }

    const { sourceColumn, targetColumn } = this.junctionColumns(delta);
    const junctionKeys = pkColumns(delta.JunctionDescriptor);
    const keys = [...junctionKeys, sourceColumn, targetColumn];

    for (const target of delta.Changed) {
      const junction = delta.Junctions.get(target)!;
      const changed = junction.changeSet().map((c) => c.Column).filter((c) => !keys.includes(c));
      if (changed.length === 0) {
        continue;
      }

      const values = updateValues(junction, changed);
      if (Object.keys(values).length === 0) {
        continue;
      }

      const pk = junction.PrimaryKeyValue;
      const keyed = junctionKeys.length !== 0 && missingKeyColumns(junction, junctionKeys).length === 0;
      if (!keyed) {
        this.assertJunctionOwnerKey(delta, 'update', sourceColumn);
      }

      const { query } = this.query(delta.Descriptor.JunctionModel!, UpdateQueryBuilder);
      const update = query.update(values);

      if (keyed) {
        wherePk(update, delta.JunctionDescriptor, pk);
        query.Context.writeHints = modelWriteHints(junction, changed);
      } else {
        update.where(sourceColumn, delta.Owner.PrimaryKeyValue).where(targetColumn, target.PrimaryKeyValue);
      }

      await update;
      junction.takeSnapshot();

      result.JunctionUpdated += 1;
    }
  }

  /** Refuses a junction statement keyed by an owner without its key: `<source> IS NULL` reaches every link of no owner. */
  protected assertJunctionOwnerKey(delta: IJunctionDelta, write: string, sourceColumn: string): void {
    const keys = pkColumns(delta.Owner.ModelDescriptor!);
    // Only a single-column owner key is checked: junction writes bind the owner's key to the one source column.
    if (keys.length === 0 || (keys.length === 1 && missingKeyColumns(delta.Owner, keys).length !== 0)) {
      throw new OrmException(`${write} of relation ${delta.Descriptor.Name} of ${delta.Owner.constructor.name} needs the owner's key value (${sourceColumn})`);
    }
  }

  protected async deleteJunctionRows(delta: IJunctionDelta, result: ISaveResult): Promise<void> {
    if (delta.RemovedKeys.length === 0) {
      return;
    }

    const sourceColumn = delta.Descriptor.JunctionModelSourceModelFKey_Name!;
    const targetColumn = delta.Descriptor.JunctionModelTargetModelFKey_Name!;
    const ownerKey = delta.Owner.PrimaryKeyValue;
    this.assertJunctionOwnerKey(delta, 'delete', sourceColumn);

    for (const batch of this.chunked(delta.RemovedKeys)) {
      const { query } = this.query(delta.Descriptor.JunctionModel!, DeleteQueryBuilder);
      await (query as DeleteQueryBuilder<unknown>).where(sourceColumn, ownerKey).whereIn(targetColumn, batch);

      result.JunctionDeleted += batch.length;
    }
  }

  /**
   * Applies the orphan policy to every detached row.
   *
   * `nullify` and `soft-delete` run first as UPDATEs, then `delete` runs as DELETEs, and the
   * deltas arrive from the sorter already ordered children-before-parents so a delete cannot
   * strand a foreign key.
   *
   * `createQuery` only adds the default `DeletedAt IS NULL` filter to a SelectQueryBuilder, so
   * these builders are unfiltered — which is what stamping an already-soft-deleted row needs.
   */
  protected async runOrphans(plan: ISortedPlan, result: ISaveResult): Promise<void> {
    const updates = plan.Orphans.filter((o) => this.effectivePolicy(o) !== OrphanPolicy.Delete);
    const deletes = plan.Orphans.filter((o) => this.effectivePolicy(o) === OrphanPolicy.Delete);

    for (const delta of updates) {
      await this.updateOrphans(delta, result);
    }

    for (const delta of deletes) {
      await this.deleteOrphans(delta, result);
    }
  }

  /**
   * The policy actually applied to `delta`.
   *
   * `delete` on a model that declares `@SoftDelete` degrades to `soft-delete`, so orphaning a
   * row and calling `destroy()` on it mean the same thing. `ModelBase.destroy()` has always
   * stamped `DeletedAt` rather than issuing a DELETE for such a model; an orphan taking the
   * other branch made "delete this row" depend on which code path reached it, and hard-erased
   * rows the model had declared should never be hard-erased.
   */
  protected effectivePolicy(delta: IOrphanDelta): OrphanPolicy {
    if (delta.Policy === OrphanPolicy.Delete && delta.TargetDescriptor.SoftDelete?.DeletedAt) {
      return OrphanPolicy.SoftDelete;
    }

    return delta.Policy;
  }

  protected async updateOrphans(delta: IOrphanDelta, result: ISaveResult): Promise<void> {
    const policy = this.effectivePolicy(delta);
    const payload = policy === OrphanPolicy.Nullify ? { [delta.Descriptor.ForeignKey]: null } : { [delta.TargetDescriptor.SoftDelete.DeletedAt]: DateTime.utc() };

    for (const batch of this.chunked(delta.PrimaryKeys)) {
      const { query } = this.query(delta.Descriptor.TargetModel, UpdateQueryBuilder);
      const update = query.update(payload);
      query.Context.writeHints = keyWriteHints(delta.TargetDescriptor, batch);
      whereAnyPk(update, delta.TargetDescriptor, batch);
      update.whereIn(delta.Descriptor.ForeignKey, delta.OwnerKeys);
      await update;

      if (policy === OrphanPolicy.Nullify) {
        result.Updated += batch.length;
      } else {
        result.SoftDeleted += batch.length;
      }
    }
  }

  protected async deleteOrphans(delta: IOrphanDelta, result: ISaveResult): Promise<void> {
    for (const batch of this.chunked(delta.PrimaryKeys)) {
      const { query } = this.query(delta.Descriptor.TargetModel, DeleteQueryBuilder<unknown>);
      query.Context.writeHints = keyWriteHints(delta.TargetDescriptor, batch);
      whereAnyPk(query, delta.TargetDescriptor, batch);
      await query.whereIn(delta.Descriptor.ForeignKey, delta.OwnerKeys);

      result.Deleted += batch.length;
    }
  }

  /** Rows per batched statement. */
  protected get chunkSize(): number {
    const chunk = this.options.chunk ?? DEFAULT_SAVE_CHUNK;
    return chunk > 0 ? chunk : DEFAULT_SAVE_CHUNK;
  }

  /** Splits `items` into runs of at most `chunkSize`. */
  protected chunked<T>(items: T[]): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += this.chunkSize) {
      out.push(items.slice(i, i + this.chunkSize));
    }
    return out;
  }
}
