/* eslint-disable prettier/prettier */
import { RelationType } from './interfaces.js';
import type { ForwardRefFunction, IModelDescriptor, IRelationDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { isModel } from './model-registry.js';
import { extractModelDescriptor } from './descriptor.js';
import { Injectable, isConstructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { OneToManyRelationList, SingleRelation } from './relation-objects.js';

export abstract class ModelHydrator {
  public abstract hydrate(target: any, values: any): void;
}

/**
 * Fills a model from data the application or a request supplies. Run by `ModelBase.fill()`; every registration runs.
 * The shipped services take only what the model descriptor names: its columns and its relations.
 */
export abstract class ModelInputHydrator {
  public abstract fill(target: ModelBase, values: Record<string, unknown>): void;
}

function descriptorOf(target: ModelBase): IModelDescriptor {
  const descriptor = target.ModelDescriptor;
  if (!descriptor) {
    throw new Error(`cannot hydrate model ${target.constructor.name}, no model descriptor found`);
  }

  return descriptor;
}

function assignColumns(target: ModelBase, values: any, descriptor: IModelDescriptor): void {
  // filter out model joined properties
  // we handle it in later
  const keys = Object.keys(values).filter((k) => descriptor.Columns?.find((c) => c.Name === k));
  keys.forEach((k) => {
    // Never re-key a model the database has already answered for: hydrate() is fed whole
    // DTOs, and a body-supplied id re-keying a fetched model redirects its next UPDATE at
    // another row. The marker is the diff baseline - `Snapshot` exists exactly when the model
    // was hydrated from a row or persisted - NOT the property value, because constructors may
    // pre-fill a default into the pkey slot and the SELECT path must still be able to key it.
    // null/undefined never touches a pkey either way.
    if (descriptor.PrimaryKey.includes(k)) {
      if (values[k] === null || values[k] === undefined) {
        return;
      }
      if (target.Snapshot) {
        return;
      }
    }

    const column = descriptor.Columns?.find((c) => c.Name === k);

    if (values[k] !== undefined) {
      const incoming = values[k];

      // A relation FK column may receive either a raw scalar id or an
      // already-resolved model instance (eg. from a DTO @Relation field).
      // When a model instance arrives, translate it to its primary key value
      // so the FK column stores the id, not the object.
      if (isModel(incoming)) {
        (target as any)[k] = incoming.PrimaryKeyValue;
      } else {
        (target as any)[k] = column?.Converter ? column.Converter.fromDB(incoming, values, descriptor.Converters.get(column.Name)?.Options) : incoming;
      }
    }
  });
}

@Injectable(ModelHydrator)
export class DbPropertyHydrator extends ModelHydrator {
  public hydrate(target: ModelBase, values: any): void {
    assignColumns(target, values, descriptorOf(target));
  }
}

@Injectable(ModelHydrator)
export class NonDbPropertyHydrator extends ModelHydrator {
  public hydrate(target: ModelBase, values: any): void {
    const descriptor = target.ModelDescriptor;
    if (!descriptor) {
      throw new Error(`cannot hydrate model ${target.constructor.name}, no model descriptor found`);
    }

    // get only properties that are not in DB
    //
    // `undefined` is skipped, `null` is not: a payload that omits a property ( or carries it as
    // undefined, which is what a partial DTO produces ) says nothing about it and must leave the
    // stored value alone, while `null` is an explicit "set it to nothing". DbPropertyHydrator has
    // always made that distinction for columns; this keeps non-db properties consistent with it,
    // so callers can hand a partial object to hydrate() without pre-filtering it themselves.
    const keys = Object.keys(values).filter((k) => descriptor.Columns?.find((c) => c.Name === k) === undefined && values[k] !== undefined && !namesModelMember(target, k));
    // checked before anything is copied: this hydrator would otherwise put the value in place of the relation object
    keys.forEach((k) => refuseMisshapenRelation(target, descriptor, k, Object.getOwnPropertyDescriptor(values, k)?.value));
    keys.forEach((k) => {
      (target as any)[k] = values[k];
    });
  }
}

function shapeOf(value: unknown): string {
  if (Array.isArray(value)) {
    return 'an array';
  }

  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A belongs-to row with data but without the target's key is a new target, which only save() inserts: update() of a
// loaded model would write the foreign key as NULL.
function refuseNewTargetOfLoadedModel(descriptor: IModelDescriptor, relation: IRelationDescriptor, value: object): void {
  const targetDescriptor = extractModelDescriptor(resolveTargetModel(relation));
  if (!isModel(value) && !isAbsentRelationRow(value, targetDescriptor) && Reflect.get(value, relation.PrimaryKey) == null) {
    throw new InvalidArgument(
      `relation ${relation.Name} of ${descriptor.Name}: an object without the key ${relation.PrimaryKey} of ${targetDescriptor?.Name} cannot replace the related row of a loaded ${descriptor.Name}; save the new ${targetDescriptor?.Name} first and pass its key`,
      relation.Name,
    );
  }
}

/** A relation's value from a body or a row: an object (or a model) for a belongs-to, an array of them otherwise; null says nothing. */
function refuseMisshapenRelation(target: ModelBase, descriptor: IModelDescriptor, key: string, value: unknown): void {
  const relation = descriptor.Relations.get(key);
  if (relation === undefined || value === null) {
    return;
  }

  if (relation.Type === RelationType.One) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new InvalidArgument(`relation ${key} of ${descriptor.Name} takes an object or a model, not ${shapeOf(value)}`, key);
    }

    if (target.Snapshot) {
      refuseNewTargetOfLoadedModel(descriptor, relation, value);
    }
  }

  if (relation.Type === RelationType.Many || relation.Type === RelationType.ManyToMany) {
    if (!Array.isArray(value)) {
      throw new InvalidArgument(`relation ${key} of ${descriptor.Name} takes an array of objects, not ${shapeOf(value)}`, key);
    }

    const at = value.findIndex((m) => !isObject(m));
    if (at !== -1) {
      throw new InvalidArgument(`relation ${key} of ${descriptor.Name} takes an array of objects, not an array holding ${value[at] === null ? 'null' : shapeOf(value[at])}`, key);
    }
  }
}

// hydrate() is fed request bodies as they are, so a key may name what the model's classes define
// instead of data: a method, an accessor (PrimaryKeyValue's setter re-keys a loaded model),
// `constructor`, `__proto__`, or ModelBase's own state (`__snapshot__`, `_container`), which by
// convention is named with a leading underscore, or a method a package put on the instance. A setter
// the model class itself declares is data.
function namesModelMember(target: ModelBase, key: string): boolean {
  const own = Object.getOwnPropertyDescriptor(target, key);
  if (own) {
    return key.startsWith('_') || !own.enumerable || !('value' in own) || typeof own.value === 'function';
  }

  for (let proto: object | null = Object.getPrototypeOf(target); proto !== null; proto = Object.getPrototypeOf(proto)) {
    const member = Object.getOwnPropertyDescriptor(proto, key);
    if (member) {
      // isModel() of a prototype: true only for the prototype of a class below ModelBase
      return member.set === undefined || !isModel(proto);
    }
  }

  return false;
}

type FillTarget = (entity: ModelBase, data: any) => void;

function hydrateOneToMany(target: ModelBase, values: any, descriptor: IModelDescriptor, fillTarget: FillTarget): void {
  for (const [key, val] of descriptor.Relations) {
    if (val.Type !== RelationType.Many) {
      continue;
    }

    if (values[key] != null) {
      const entity = target as any;

      const mapRel = values[key].map((x: any) => {
        const tEntity = !isConstructor(val.TargetModel) ? new ((val.TargetModel as ForwardRefFunction)())() : new (val.TargetModel as any)();
        (tEntity as any)['__relationKey__'] = key;
        fillTarget(tEntity, x);
        return tEntity;
      });

      const rel = new OneToManyRelationList(target, val, mapRel);
      // Only reached under `values[key] != null`, i.e. only when the row actually carried
      // relation data — so this never marks a relation the query did not ask for.
      rel.Populated = true;
      entity[key] = rel;
      target.snapshotRelation(key);
      delete (target as any)[val.ForeignKey];
    }
  }
}

@Injectable(ModelHydrator)
export class OneToManyRelationHydrator extends ModelHydrator {
  public hydrate(target: ModelBase, values: any): void {
    hydrateOneToMany(target, values, descriptorOf(target), (entity, data) => entity.hydrate(data));
  }
}

function resolveTargetModel(relation: IRelationDescriptor) {
  return !isConstructor(relation.TargetModel) ? (relation.TargetModel as ForwardRefFunction)() : relation.TargetModel;
}

// A NULL belongsTo still arrives as a row of nulls, plus one nested row per relation populated
// under it, so only those relation keys may recurse; any other non-null value is data.
function isAbsentRelationRow(row: object, descriptor: IModelDescriptor | null): boolean {
  return Object.entries(row).every(([name, value]) => {
    if (value === null || value === undefined) {
      return true;
    }

    const nested = descriptor?.Relations.get(name);
    if (nested?.Type === RelationType.One && typeof value === 'object' && !isModel(value)) {
      return isAbsentRelationRow(value, extractModelDescriptor(resolveTargetModel(nested)));
    }

    return false;
  });
}

function hydrateOneToOne(target: ModelBase, values: any, descriptor: IModelDescriptor, fillTarget: FillTarget): void {
  for (const [key, val] of descriptor.Relations) {
    if (val.Type !== RelationType.One) {
      continue;
    }

    if (values[key] != null) {
      const entity = target as any;

      // Accept an already-resolved model instance passed under the relation
      // name: attach it directly and translate its PK into the FK column,
      // instead of trying to re-hydrate it from a plain data object.
      if (isModel(values[key])) {
        entity[key] = new SingleRelation(target, val.TargetModel, val, values[key]);
        (target as any)[val.ForeignKey] = values[key].PrimaryKeyValue;
        continue;
      }

      const targetModel = resolveTargetModel(val);
      let tEntity = undefined;
      if (!isAbsentRelationRow(values[key], extractModelDescriptor(targetModel))) {
        tEntity = new targetModel();
        fillTarget(tEntity, values[key]);
        (tEntity as any)['__relationKey__'] = key;
      }

      const rel = new SingleRelation(target, val.TargetModel, val, tEntity);
      // Same guard as OneToManyRelationHydrator: `values[key] != null` means the query
      // joined this relation in.
      rel.Populated = true;
      entity[key] = rel;
      target.snapshotRelation(key);
    }
  }
}

@Injectable(ModelHydrator)
export class OneToOneRelationHydrator extends ModelHydrator {
  public hydrate(target: ModelBase, values: any): void {
    hydrateOneToOne(target, values, descriptorOf(target), (entity, data) => entity.hydrate(data));
  }
}

@Injectable(ModelHydrator)
export class JunctionModelPropertyHydrator extends ModelHydrator {
  public hydrate(target: ModelBase, values: any): void {
    const descriptor = target.ModelDescriptor;
    if (!descriptor) {
      throw new Error(`cannot hydrate model ${target.constructor.name}, no model descriptor found`);
    }

    for (const jt of descriptor.JunctionModelProperties) {
      const entity = new jt.Model();
      entity.hydrate(values.JunctionModel);

      (target as any)[jt.Name] = entity;
    }
  }
}

@Injectable(ModelInputHydrator)
export class ColumnInputHydrator extends ModelInputHydrator {
  public fill(target: ModelBase, values: Record<string, unknown>): void {
    assignColumns(target, values, descriptorOf(target));
  }
}

/** A relation's value as given: the services below replace a belongs-to and a has-many with relation objects, a many-to-many stays as given. */
@Injectable(ModelInputHydrator)
export class RelationValueInputHydrator extends ModelInputHydrator {
  public fill(target: ModelBase, values: Record<string, unknown>): void {
    const descriptor = descriptorOf(target);
    const keys = Object.keys(values).filter((k) => descriptor.Relations.has(k) && values[k] !== undefined);
    // checked before anything is assigned, so a refused value leaves every relation as it was
    keys.forEach((k) => refuseMisshapenRelation(target, descriptor, k, values[k]));
    keys.forEach((k) => {
      (target as any)[k] = values[k];
    });
  }
}

@Injectable(ModelInputHydrator)
export class OneToManyRelationInputHydrator extends ModelInputHydrator {
  public fill(target: ModelBase, values: Record<string, unknown>): void {
    hydrateOneToMany(target, values, descriptorOf(target), (entity, data) => entity.fill(data));
  }
}

@Injectable(ModelInputHydrator)
export class OneToOneRelationInputHydrator extends ModelInputHydrator {
  public fill(target: ModelBase, values: Record<string, unknown>): void {
    hydrateOneToOne(target, values, descriptorOf(target), (entity, data) => entity.fill(data));
  }
}
