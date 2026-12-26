/* eslint-disable prettier/prettier */
import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { createQuery, SelectQueryBuilder } from './builders.js';
import { ORM_CONNECTION } from './tokens.js';
import { hydratedValue } from './column-values.js';
import { extractModelDescriptor } from './descriptor.js';
import type { OrmDriver } from './driver.js';
import { OptimisticLockError, OrmException } from './exceptions.js';
import { IdentityMap } from './identity-map.js';
import { RelationType } from './interfaces.js';
import type { IIdentityMap, IModelDescriptor, ISaveOptions, ISaveResult } from './interfaces.js';
import type { ModelBase } from './model.js';
import { pkColumns, pkKeyString, whereAnyPk } from './primary-keys.js';
import { snapshotEquals, snapshotFromRow } from './snapshot.js';
import { SubjectBuilder } from './subject-builder.js';
import { SubjectExecutor } from './subject-executor.js';
import { SubjectSorter } from './subject-sorter.js';
import { captureWriteState, versionLock } from './versioning.js';

/**
 * The `save()` entry point: one transaction, one identity map, one ordered plan.
 */
export class UnitOfWork {
  /**
   * Persists everything reachable from `root` atomically.
   *
   * @param root - the model `save()` was called on
   * @param options - `reload` to diff against current database state; `chunk` to bound the row
   *        count of the statements that ARE batched — junction inserts and the key lists of
   *        orphan statements. It does not apply to model inserts: those run one statement per
   *        row so each generated key can be read back exactly. See {@link ISaveOptions}.
   */
  public static async save(root: ModelBase, options?: ISaveOptions): Promise<ISaveResult> {
    const descriptor = extractModelDescriptor(root.constructor);

    if (!descriptor) {
      throw new OrmException(`model ${root.constructor.name} has no descriptor, use the @Model decorator`);
    }

    const driver = DI.resolve(ORM_CONNECTION, [descriptor.Connection, root.constructor]);

    if (!driver) {
      throw new OrmException(`model ${descriptor.Name} has invalid connection ${descriptor.Connection}`);
    }

    const rollbacks: Array<() => void> = [];
    try {
      return await driver.transaction(async () => {
        const identityMap = UnitOfWork.identityMapFor(driver);
        const builder = new SubjectBuilder(identityMap);

        const models = builder.collect(root);
        UnitOfWork.assertSingleConnection(models, descriptor, driver);
        rollbacks.push(captureWriteState(models));

        if (options?.reload) {
          await UnitOfWork.reloadSnapshots(models, driver);
        }

        const set = builder.buildFrom(models);
        const plan = new SubjectSorter().sort(set);
        const result = await new SubjectExecutor(options ?? {}, driver).execute(plan);

        UnitOfWork.resnapshotRelations(models);

        return result;
      });
    } catch (err) {
      rollbacks.forEach((rollback) => rollback());
      throw err;
    }
  }

  /**
   * The identity map for this save. Reused across saves inside one transaction so a row
   * touched by two of them is still one object; created fresh otherwise. Nothing survives
   * the transaction ( decision D7 ).
   */
  protected static identityMapFor(driver: OrmDriver): IIdentityMap {
    const ctx = driver.Transactions.Current;

    if (!ctx) {
      return new IdentityMap();
    }

    if (!ctx.IdentityMap) {
      ctx.IdentityMap = new IdentityMap();
    }

    return ctx.IdentityMap;
  }

  /**
   * Whether rows of `connection` can be written through `root`'s transaction: it is the root's
   * own connection ( by its name or by a name that resolves to it: `default`, a `db.Aliases` entry ), or
   * one on the same server ( equal `SharedServer`, same driver ).
   */
  public static sharesTransaction(root: OrmDriver, connection: string | null, model?: Class<ModelBase>): boolean {
    const other = DI.resolve(ORM_CONNECTION, [connection, model]);
    return !!other && root.sharesServerWith(other);
  }

  /**
   * A graph spanning two connections cannot be persisted atomically — the transaction only
   * covers one of them. Fail loudly rather than commit half of it. Connections on one server
   * ( see {@link sharesTransaction} ) are the exception: their rows go through the root's.
   *
   * A persisted many-to-many target is not collected ( only its junction row is written ), so it
   * may live anywhere; the junction table is what must share the root's transaction.
   */
  protected static assertSingleConnection(models: ModelBase[], root: IModelDescriptor, driver: OrmDriver): void {
    const refuse = (name: string, connection: string | null) => {
      throw new OrmException(`save() cannot span connections: ${root.Name} is on connection ${root.Connection} but ${name} is on ${connection}. Save each connection's graph separately.`);
    };

    for (const model of models) {
      const descriptor = extractModelDescriptor(model.constructor);
      if (!descriptor) {
        continue;
      }

      if (!UnitOfWork.sharesTransaction(driver, descriptor.Connection, model.constructor)) {
        refuse(descriptor.Name, descriptor.Connection);
      }

      for (const [name, relation] of descriptor.Relations) {
        // eslint-disable-next-line security/detect-object-injection
        if (relation.Type !== RelationType.ManyToMany || !relation.JunctionModel || (model as ModelBase & Record<string, { Populated?: boolean } | undefined>)[name]?.Populated !== true) {
          continue;
        }

        const junction = extractModelDescriptor(relation.JunctionModel);
        if (junction && !UnitOfWork.sharesTransaction(driver, junction.Connection, relation.JunctionModel)) {
          refuse(junction.Name, junction.Connection);
        }
      }
    }
  }

  /**
   * Re-reads every already-persisted model's row and rebases it on the database's current
   * values, batched one SELECT per model class.
   *
   * This is a three-way merge between the hydration baseline, the model, and the row as it
   * stands now. A column the caller edited keeps the caller's value and is rebased so it is
   * written; a column the caller did not touch is reset to the current database value on the
   * model *and* in the baseline, so it drops out of the diff and is not written at all.
   *
   * Moving only the baseline would do the exact opposite of the intent: the model would still
   * hold the stale hydration value, the diff would report `current -> stale`, and the UPDATE
   * would clobber whatever another process wrote. The model has to move too.
   *
   * This is a last-write-wins rebase, not conflict detection: two callers editing the same
   * column still race, and neither is told. A `@Version` model is the exception: it keeps the
   * version it was read at, so the stale one gets `OptimisticLockError`.
   */
  protected static async reloadSnapshots(models: ModelBase[], root: OrmDriver): Promise<void> {
    const byConstructor = new Map<Constructor<ModelBase>, ModelBase[]>();

    for (const model of models) {
      // A composite key is a tuple, and a tuple is ALWAYS truthy — check every part.
      const pk = model.PrimaryKeyValue;
      const missing = Array.isArray(pk) ? pk.some((v) => v === null || v === undefined) : pk === null || pk === undefined;

      if (model.Snapshot === null || missing) {
        continue;
      }

      const ctor = model.constructor as Constructor<ModelBase>;
      const list = byConstructor.get(ctor) ?? [];
      list.push(model);
      byConstructor.set(ctor, list);
    }

    for (const [ctor, group] of byConstructor) {
      const descriptor = extractModelDescriptor(ctor)!;
      const { query } = createQuery(ctor, SelectQueryBuilder, true, DI.resolve(ORM_CONNECTION, [descriptor.Connection, ctor]) === root ? undefined : root);

      // The row decides between an update and an insert: no result cache may answer for it.
      const select = (query as SelectQueryBuilder<unknown>).select('*').onPrimary();
      whereAnyPk(select, descriptor, group.map((m) => m.PrimaryKeyValue));

      const fresh = (await select.asRaw<Record<string, unknown>[]>()) as Record<string, unknown>[];

      // Index by the flattened key so a composite key matches without a nested scan.
      const byKey = new Map<string, Record<string, unknown>>();
      for (const row of fresh) {
        // Keyed in the model's form: a converted key ( a binary uuid ) reads differently in the raw row.
        const key = Object.fromEntries(pkColumns(descriptor).map((column) => [column, hydratedValue(descriptor, column, row)]));
        byKey.set(pkKeyString(key, descriptor), row);
      }

      for (const model of group) {
        const row = byKey.get(pkKeyString(model, descriptor));

        if (!row) {
          if (descriptor.VersionColumn) {
            throw new OptimisticLockError(ctor.name, model.PrimaryKeyValue, versionLock(model)!.expected);
          }

          // The row is gone. Clearing the snapshot reclassifies the model as an INSERT,
          // which re-creates it rather than emitting an UPDATE that matches nothing.
          model.clearSnapshot();
          continue;
        }

        UnitOfWork.rebaseOnRow(model, row, descriptor);
      }
    }
  }

  protected static rebaseOnRow(model: ModelBase, row: Record<string, unknown>, descriptor: IModelDescriptor): void {
    const baseline = model.Snapshot!.Columns;
    const current = snapshotFromRow(descriptor, row);
    const converterOf = new Map((descriptor.Columns ?? []).map((c) => [c.Name, c.Converter]));

    for (const [name, value] of current) {
      // eslint-disable-next-line security/detect-object-injection
      const callerEdited = !snapshotEquals(baseline.get(name), (model as any)[name], converterOf.get(name));

      // The version stays the one the model was read at, so a stale model is still refused.
      if (!callerEdited && name !== descriptor.VersionColumn) {
        // Untouched by this caller: adopt the database's value so it is neither written
        // back stale nor reported as a change.
        // eslint-disable-next-line security/detect-object-injection
        (model as any)[name] = value;
      }

      baseline.set(name, value);
    }
  }

  /**
   * Re-records every populated relation's member keys after a successful save, so a second
   * `save()` on the same graph sees no membership change and emits nothing.
   */
  protected static resnapshotRelations(models: ModelBase[]): void {
    for (const model of models) {
      const descriptor = extractModelDescriptor(model.constructor);
      if (!descriptor) {
        continue;
      }

      for (const [name, relation] of descriptor.Relations) {
        if (relation.Type === RelationType.Query || relation.Type === RelationType.Virtual) {
          continue;
        }

        // eslint-disable-next-line security/detect-object-injection
        const rel = (model as any)[name];

        if (rel?.Populated === true || (relation.Type === RelationType.One && rel?.Value)) {
          model.snapshotRelation(name);
        }
      }
    }
  }
}
