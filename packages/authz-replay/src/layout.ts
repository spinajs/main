import type { ChangeKind, ResourceType } from '@spinajs/authz';

export interface StreamRow {
  readonly entity: string;
  readonly id: string;
}

/**
 * Where the changes of one authz kind sit in row history: entities (tables) registered with `registerReplayState` or
 * `declareReplayState` of `@spinajs/replay-orm`. A replay key is unique within its kind and a row id only within its
 * table, so a kind kept in several tables names the table in its keys.
 */
export interface KindLayout {
  readonly kind: ChangeKind;
  /** Read at every replay, so a model registered after the boot (an `@AccessResource` model) is in it. */
  entities(): readonly string[];
  keyOf(entity: string, id: string): string;
  /** undefined: no table of the kind holds the key. */
  rowOf(key: string): StreamRow | undefined;
  /** The tables whose coverage answers `since(kind, type)`; `type` is set for `column` only. */
  coverageOf(type: ResourceType | undefined): readonly string[];
}

/** The layout of a kind kept in one table: the replay key is the row id. */
export function oneEntity(kind: ChangeKind, entity: string): KindLayout {
  return {
    kind,
    entities: () => [entity],
    keyOf: (_entity, id) => id,
    rowOf: (key) => ({ entity, id: key }),
    coverageOf: () => [entity],
  };
}
