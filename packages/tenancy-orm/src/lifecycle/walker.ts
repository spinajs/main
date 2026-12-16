import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { RelationType, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, ModelBase, Orm } from '@spinajs/orm';

import { TenantModels, nameOf } from '../tenant-models.js';

export interface TenantDataModel {
  /** The ORM's model class of the table. */
  readonly model: Class<ModelBase>;
  readonly name: string;
  readonly table: string;
  readonly isolation: 'row' | 'schema';
}

export interface TenantDataPlan {
  /** One per tenant table on a configured connection: row-mode parents first, then schema-mode ones. */
  readonly models: readonly TenantDataModel[];
  /** Row-mode models in the order their rows are deleted: a model before every model it references. */
  readonly deleteOrder: readonly TenantDataModel[];
  /** Row-mode models that reference each other in a circle, so no order deletes them; a deletion refuses them. */
  readonly cycle: readonly string[];
  /** Relations through which a shared model points at a tenant model. */
  readonly notes: readonly string[];
}

/** Who references whom through one relation of `owner`: [from, to], `from` holding the key. */
function referencesOf(owner: unknown, relation: IRelationDescriptor): Array<[unknown, unknown]> {
  switch (relation.Type) {
    case RelationType.One:
      return [[owner, relation.TargetModel]];
    case RelationType.Many:
      return [[relation.TargetModel, owner]];
    case RelationType.ManyToMany:
      return relation.JunctionModel === undefined
        ? []
        : [
            [relation.JunctionModel, owner],
            [relation.JunctionModel, relation.TargetModel],
          ];
    default:
      return [];
  }
}

/** Kahn's order over "a references b, so a goes first"; what is left over is a cycle. */
export function deletionOrder(rows: readonly TenantDataModel[], references: ReadonlyMap<TenantDataModel, ReadonlySet<TenantDataModel>>): { order: TenantDataModel[]; cycle: string[] } {
  const waiting = new Map<TenantDataModel, number>(rows.map((m) => [m, 0]));
  for (const targets of references.values()) {
    for (const target of targets) waiting.set(target, (waiting.get(target) ?? 0) + 1);
  }
  const order: TenantDataModel[] = [];
  const ready = rows.filter((m) => waiting.get(m) === 0);
  for (let next = ready.shift(); next !== undefined; next = ready.shift()) {
    order.push(next);
    for (const target of references.get(next) ?? []) {
      const left = (waiting.get(target) ?? 0) - 1;
      waiting.set(target, left);
      if (left === 0) ready.push(target);
    }
  }
  return { order, cycle: rows.filter((m) => !order.includes(m)).map((m) => m.name) };
}

/**
 * The tenant models of the running application and how they reference each other, read from the ORM's model
 * descriptors: the relations the manifest's `ModelEntry.relations` is extracted from.
 */
export function tenantDataPlan(orm: Orm): TenantDataPlan {
  const { byTable, byClass, owners } = readModels(orm);
  const { references, notes } = readReferences(owners, byClass);
  const models = [...byTable.values()];
  const rows = models.filter((m) => m.isolation === 'row');
  const { order, cycle } = deletionOrder(rows, references);
  const placed = models.filter((m) => m.isolation === 'schema');
  return { models: [...[...order].reverse(), ...rows.filter((m) => cycle.includes(m.name)), ...placed], deleteOrder: order, cycle, notes: [...notes] };
}

type Owner = { model: unknown; relations: IRelationDescriptor[] };

function readModels(orm: Orm): { byTable: Map<string, TenantDataModel>; byClass: Map<unknown, TenantDataModel>; owners: Owner[] } {
  const tenantModels = DI.resolve(TenantModels);
  const byTable = new Map<string, TenantDataModel>();
  const byClass = new Map<unknown, TenantDataModel>();
  const owners: Owner[] = [];
  for (const info of orm.Models) {
    const descriptor = extractModelDescriptor(info.type);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    if (descriptor === null || driver === undefined || !descriptor.TableName) continue;
    owners.push({ model: info.type, relations: [...descriptor.Relations.values()] });
    const isolation = tenantModels.isolationOf(info.type);
    if (isolation === undefined) continue;
    const key = `${driver.Options.Name}/${descriptor.TableName.toLowerCase()}`;
    const data = byTable.get(key) ?? { model: info.type, name: info.name, table: descriptor.TableName, isolation };
    byTable.set(key, data);
    byClass.set(info.type, data);
  }
  return { byTable, byClass, owners };
}

function readReferences(owners: readonly Owner[], byClass: ReadonlyMap<unknown, TenantDataModel>): { references: Map<TenantDataModel, Set<TenantDataModel>>; notes: Set<string> } {
  const references = new Map<TenantDataModel, Set<TenantDataModel>>();
  const notes = new Set<string>();
  for (const { model, relations } of owners) {
    for (const relation of relations) {
      for (const [from, to] of referencesOf(model, relation)) {
        const target = byClass.get(to);
        if (target === undefined) continue;
        const source = byClass.get(from);
        if (source === undefined) {
          notes.add(`${nameOf(from)} points at the tenant model ${target.name} (${nameOf(model)}.${relation.Name}); its rows outlive the tenant`);
        } else if (source !== target && source.isolation === 'row' && target.isolation === 'row') {
          references.set(source, (references.get(source) ?? new Set()).add(target));
        }
      }
    }
  }
  return { references, notes };
}
