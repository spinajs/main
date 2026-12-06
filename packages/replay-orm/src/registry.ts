import { InvalidOperation } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { registerHistory } from '@spinajs/orm-history';
import type { HistoryOptions } from '@spinajs/orm-history';

/** Where a model's history is: the trail it is tracked in and the subject type of its events. */
export interface ReplayStreamOptions {
  /** Default: the model's table, as orm-history's. */
  readonly entity?: string;
  /** Default `history`, as orm-history's. */
  readonly trail?: string;
}

export interface ReplayStream {
  readonly model: ModelBaseClass;
  readonly entity: string;
  readonly trail: string;
}

// Registrations run at import, before any container exists, so they are module state (as @History declarations are in orm-history).
const streams = new Map<string, ReplayStream>();

/** Tracks `model` with `registerHistory(model, options)` and makes its entity readable by replay. */
export function registerReplayState(model: ModelBaseClass, options: HistoryOptions = {}): void {
  registerHistory(model, options);
  declareReplayState(model, options);
}

/** Makes the entity of a model tracked elsewhere (its own `@History`, an `audit.data.rules` entry) readable by replay. */
export function declareReplayState(model: ModelBaseClass, options: ReplayStreamOptions = {}): void {
  const entity = options.entity ?? extractModelDescriptor(model)?.TableName;
  if (!entity) throw new InvalidOperation(`replay-orm: ${model.name} has no table (no @Model), so it has no entity to replay`);
  const known = streams.get(entity);
  if (known !== undefined && known.model !== model) throw new InvalidOperation(`replay-orm: the entity ${entity} is registered for ${known.model.name} already; one model per entity`);
  streams.set(entity, { model, entity, trail: options.trail ?? 'history' });
}

export function replayStream(entity: string): ReplayStream {
  const stream = streams.get(entity);
  if (stream === undefined) throw new InvalidOperation(`replay-orm: no model is registered for replay under the entity ${entity}; register it with registerReplayState`);
  return stream;
}
