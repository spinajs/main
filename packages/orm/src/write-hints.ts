import type { IModelDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { hasPk } from './primary-keys.js';
import { effectiveForeignKeys } from './relation-keys.js';
import { baselineValue } from './snapshot.js';

/**
 * One row a write statement changes, attached by the code that holds it before the statement runs. `key` is the row's
 * primary key as the model holds it (a scalar, or a tuple or object for a composite key). `before` holds every column of
 * the row as it was loaded, `after` the columns the statement writes; a column missing from `before` has an unknown old
 * value.
 */
export interface WriteHint {
  readonly key: unknown;
  readonly before?: Readonly<Record<string, unknown>>;
  readonly after?: Readonly<Record<string, unknown>>;
}

function isKnownKey(key: unknown): boolean {
  return key !== null && key !== undefined;
}

function writtenValues(model: ModelBase, changed: readonly string[]): Record<string, unknown> {
  // A foreign key re-pointed through its relation reaches its column only after the statement; toSql() writes the relation's.
  const foreignKeys = effectiveForeignKeys(model);
  return Object.fromEntries(changed.map((column) => [column, foreignKeys.has(column) ? foreignKeys.get(column) : Reflect.get(model, column)]));
}

/** The hint of a model instance; `changed` names the columns the statement writes, none for a delete. */
export function modelWriteHints(model: ModelBase, changed?: readonly string[]): WriteHint[] | undefined {
  const descriptor = model.ModelDescriptor;
  const key: unknown = model.PrimaryKeyValue;
  if (!descriptor || !hasPk(descriptor) || !isKnownKey(key)) {
    return undefined;
  }

  const snapshot = model.Snapshot;
  const before = snapshot === null ? undefined : Object.fromEntries([...snapshot.Columns].map(([column, value]) => [column, baselineValue(value)]));
  const after = changed === undefined ? undefined : writtenValues(model, changed);

  return [{ key, ...(before && { before }), ...(after && { after }) }];
}

/** Hints that name rows by key only, for a statement that changes rows nobody loaded. */
export function keyWriteHints(descriptor: IModelDescriptor, keys: readonly unknown[]): WriteHint[] | undefined {
  return hasPk(descriptor) && keys.every(isKnownKey) ? keys.map((key) => ({ key })) : undefined;
}
