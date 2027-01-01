import _ from 'lodash';
import { OrmException } from './exceptions.js';
import { RelationType } from './interfaces.js';
import type { IModelDescriptor, IRelationDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { pkColumns } from './primary-keys.js';
import { snapshotEquals } from './snapshot.js';

interface IHeldTarget {
  relation: IRelationDescriptor;
  /** The model's `SingleRelation`, whose `Value` is `target`. */
  holder: object;
  target: object;
}

/** The target each `@BelongsTo` accepted by `accepts` holds. */
function heldTargets(model: ModelBase, accepts: (relation: IRelationDescriptor) => boolean): IHeldTarget[] {
  const held: IHeldTarget[] = [];
  for (const [, relation] of model.ModelDescriptor?.Relations ?? []) {
    if (relation.Type !== RelationType.One || !relation.ForeignKey || !accepts(relation)) {
      continue;
    }

    const holder: unknown = Reflect.get(model, relation.Name);
    if (holder === null || typeof holder !== 'object') {
      continue;
    }

    const target: unknown = Reflect.get(holder, 'Value');
    if (target !== null && typeof target === 'object') {
      held.push({ relation, holder, target });
    }
  }

  return held;
}

/**
 * The value `model` writes for every foreign key a @BelongsTo currently manages, keyed by column name. A relation
 * holding a target owns its foreign key: `toSql()` writes the target's join-column value ( `Relation.PrimaryKey` — the
 * target's primary key unless `@BelongsTo` names another column ), so a direct write to the column never reaches the
 * database. A relation holding null or undefined owns nothing and is absent here, leaving the column to speak for
 * itself: NULL after a `detach()`, untouched after a `populate()` that found no row.
 *
 * A @Recursive relation is excluded whatever it holds: `toSql()` writes its foreign key from the raw column,
 * overriding the relation, so the column is what reaches the database.
 *
 * The single place that answers "what does this model persist for this column", so the snapshot baseline and the diff
 * can never read the question differently.
 */
export function effectiveForeignKeys(model: ModelBase): Map<string, unknown> {
  return new Map(heldTargets(model, (relation) => !relation.Recursive).map(({ relation, target }) => [relation.ForeignKey, Reflect.get(target, relation.PrimaryKey)]));
}

/**
 * Points the belongs-to of `member`, a row in the has-many `list` of `owner`, at `owner` when it still holds the owner
 * the row is stored with. That target decides the foreign key of the write, so the row would stay with its old owner. A
 * target attached since the row was read is the caller's own move and is kept.
 */
export function leaveStoredOwner(member: ModelBase, list: IRelationDescriptor, owner: ModelBase): void {
  const column = list.ForeignKey;
  const converter = member.ModelDescriptor?.Columns.find((c) => c.Name === column)?.Converter;
  const isStored = (key: unknown) => snapshotEquals(member.Snapshot?.Columns.get(column), key, converter);
  if (member.IsNew || isStored(Reflect.get(owner, list.PrimaryKey))) {
    return;
  }

  for (const { relation, holder, target } of heldTargets(member, (r) => r.ForeignKey === column)) {
    if (isStored(Reflect.get(target, relation.PrimaryKey))) {
      Reflect.set(holder, 'Value', owner);
    }
  }
}

/** Remembers the target each `@BelongsTo` of `model` holds; the returned function puts them back. */
export function captureHeldTargets(model: ModelBase): () => void {
  const held = heldTargets(model, () => true);
  return () => held.forEach(({ holder, target }) => Reflect.set(holder, 'Value', target));
}

/**
 * Remembers the members of each to-many list of `model`; the returned function puts them back. `Populated` goes with
 * them: an emptied list that says it was loaded reads as an owner without rows.
 */
export function captureLists(model: ModelBase): () => void {
  const lists = [...(model.ModelDescriptor?.Relations.keys() ?? [])]
    .map((name): unknown => Reflect.get(model, name))
    .filter((list): list is unknown[] => Array.isArray(list))
    .map((list) => ({ list, members: [...list], populated: Reflect.get(list, 'Populated') as unknown }));

  return () => {
    for (const { list, members, populated } of lists) {
      list.length = 0;
      list.push(...members);
      Reflect.set(list, 'Populated', populated);
    }
  };
}

/**
 * Refuses a write whose belongs-to holds a target without its join-column value: the row would point at no owner. A
 * `@Recursive` relation is checked only when its raw foreign-key column holds no value, because `toSql()` writes that
 * column whatever the relation holds. Not part of toSql(): save() serializes a deferred self-reference before its
 * target has a key.
 */
export function refuseTargetWithoutKey(model: ModelBase, write: 'insert' | 'update'): void {
  for (const { relation, target } of heldTargets(model, (r) => !r.Recursive || _.isNil(Reflect.get(model, r.ForeignKey)))) {
    if (_.isNil(Reflect.get(target, relation.PrimaryKey))) {
      throw new OrmException(`${write} of relation ${relation.Name} of ${model.constructor.name} needs the owner's key value (${relation.ForeignKey})`);
    }
  }
}

/**
 * The values an UPDATE writes for `changed`. `toSql()` leaves out a relation-managed foreign key that is null or
 * undefined while its relation holds nothing, and SQLite's converter any undefined property, so that an INSERT lets the
 * column default apply. An UPDATE writes NULL for such a change, as the other dialects do for an undefined column; only a
 * relation-managed key set to undefined stays unwritten, on every dialect.
 */
export function updateValues(model: ModelBase, changed: readonly string[]): Record<string, unknown> {
  const values = _.pick(model.toSql() as Record<string, unknown>, changed);
  const managedKeys = new Set([...(model.ModelDescriptor?.Relations.values() ?? [])].map((relation) => relation.ForeignKey));
  for (const column of changed) {
    const value: unknown = Reflect.get(model, column);
    if (!(column in values) && (value === null || (value === undefined && !managedKeys.has(column)))) {
      values[column] = null;
    }
  }

  return values;
}

/**
 * The values an INSERT writes for `model`. `toSql()` leaves out a @BelongsTo foreign key that is null while its relation
 * holds nothing; a null the caller set is written as NULL, as for a plain column. A null the constructor filled in from
 * the column default stays out, so the database default applies.
 */
export function insertValues(model: ModelBase): Record<string, unknown> {
  const values = model.toSql() as Record<string, unknown>;
  const defaulted = new Set(model.defaultedColumns());
  for (const relation of model.ModelDescriptor?.Relations.values() ?? []) {
    const column = relation.ForeignKey;
    if (relation.Type === RelationType.One && column && !(column in values) && Reflect.get(model, column) === null && !defaulted.has(column)) {
      values[column] = null;
    }
  }

  return values;
}

/** What `target` stands for in `column`: the value the belongs-to on that column to its class joins on, else its primary key. */
export function keyOfTarget(descriptor: IModelDescriptor, column: string, target: ModelBase): unknown {
  const relation = [...descriptor.Relations.values()].find((r) => r.Type === RelationType.One && r.ForeignKey === column && target instanceof r.TargetModel);
  return relation ? Reflect.get(target, relation.PrimaryKey) : target.PrimaryKeyValue;
}

/** The key columns `source` holds no value for. Only `null` and `undefined` are missing; `0` and `''` are keys. */
export function missingKeyColumns(source: object, columns: readonly string[]): string[] {
  return columns.filter((column) => {
    const value: unknown = Reflect.get(source, column);
    return value === null || value === undefined;
  });
}

/** Refuses many-to-many link writes when a target's join value is missing: the link would point at no row, or be deleted by mistake. */
export function assertLinkKeys(relation: IRelationDescriptor, owner: object, keys: readonly unknown[]): void {
  if (keys.some((key) => _.isNil(key))) {
    throw new OrmException(`a link of relation ${relation.Name} of ${owner.constructor.name} needs the target's key value (${relation.TargetModel.name}.${relation.ForeignKey})`);
  }
}

/** The value the junction row of `member` holds: its column named by `targetModelPKey`, the primary key by default. */
export function linkKeyOf(relation: IRelationDescriptor, owner: object, member: object): unknown {
  const key: unknown = Reflect.get(member, relation.ForeignKey);
  assertLinkKeys(relation, owner, [key]);
  return key;
}

/**
 * Refuses an UPDATE of a row whose key value is missing: `wherePk()` would compile `<pk> IS NULL`, which matches no row,
 * and the statement would resolve as a success. Only `null` and `undefined` are missing; `0` and `''` are keys. A model
 * without a primary key column is left to `wherePk()`'s own refusal.
 */
export function assertUpdateKey(descriptor: IModelDescriptor, source: object): void {
  const missing = missingKeyColumns(source, pkColumns(descriptor));
  if (missing.length !== 0) {
    throw new OrmException(`update of ${descriptor.Name} needs its primary key value (${missing.join(', ')})`);
  }
}

/**
 * Copies the value each @BelongsTo relation just wrote back onto its foreign-key column, so the model agrees with the
 * row. Call it after a statement that wrote those keys, before `takeSnapshot()`.
 *
 * Without it a foreign key written directly and then overridden by its relation keeps the overridden value in the
 * column, the snapshot records that value as the baseline, and the model reads dirty forever - every `save()` minting
 * an UPDATE that changes nothing.
 */
export function writeBackRelationKeys(model: ModelBase): void {
  for (const [name, value] of effectiveForeignKeys(model)) {
    Reflect.set(model, name, value);
  }
}
