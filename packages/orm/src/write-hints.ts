import type { IModelDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { baselineValue } from './snapshot.js';
import { rowTagKey } from './tag-value.js';

/**
 * One row a write statement changes, attached by the code that holds it before the statement runs. `before` holds every
 * column of the row as it was loaded, `after` the columns the statement writes; a column missing from `before` has an
 * unknown old value.
 */
export interface WriteHint {
  readonly id: string;
  readonly before?: Readonly<Record<string, unknown>>;
  readonly after?: Readonly<Record<string, unknown>>;
}

/** The hint of a model instance; `changed` names the columns the statement writes, none for a delete. */
export function modelWriteHints(model: ModelBase, changed?: readonly string[]): WriteHint[] | undefined {
  const descriptor = model.ModelDescriptor;
  const id = descriptor ? rowTagKey(descriptor, model.PrimaryKeyValue) : undefined;
  if (id === undefined) {
    return undefined;
  }

  const snapshot = model.Snapshot;
  const before = snapshot === null ? undefined : Object.fromEntries([...snapshot.Columns].map(([column, value]) => [column, baselineValue(value)]));
  const after = changed === undefined ? undefined : Object.fromEntries(changed.map((column) => [column, Reflect.get(model, column)]));

  return [{ id, ...(before && { before }), ...(after && { after }) }];
}

/** Hints that name rows by key only, for a statement that changes rows nobody loaded. */
export function keyWriteHints(descriptor: IModelDescriptor, keys: readonly unknown[]): WriteHint[] | undefined {
  const ids = keys.map((key) => rowTagKey(descriptor, key));
  return ids.every((id): id is string => id !== undefined) ? ids.map((id) => ({ id })) : undefined;
}
