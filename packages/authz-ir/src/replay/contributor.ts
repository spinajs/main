import type { ChangeKind, Permission, ResourceRef, ResourceType } from '@spinajs/authz';

import type { CaveatDef, ObjectRef, OpaqueRef, PolicyIR, RelationDef, RelationName, Rewrite, TupleSubjectRef, TypeName } from '../ir.js';
import type { KeyState, ReplayChange } from './ports.js';

/**
 * A row a store holds now: its changelog key, its image in the payload shape the store logs, and what it relates. Two
 * items carry a placeholder `subject` that nothing may read: one whose image `subjectAt` cannot decode (the key is a
 * gap), and a key named without a row (`image` undefined, such as a column cleared since), whose subject at T comes
 * from its history.
 */
export interface CurrentItem<S> {
  key: string;
  image: unknown;
  subject: S;
}

export interface HistoryEdge {
  key: string;
  object: ObjectRef;
  relation: RelationName;
  subject: TupleSubjectRef;
}

/**
 * Rebuilds the relations one store serves at an instant, from its current rows and its changelog kind. Images are
 * plain JSON: a Map, a Set, a bigint or a non-finite number never compares equal, so it makes its key a gap.
 */
export interface HistoryContributor {
  readonly kind: ChangeKind;
  /**
   * Precision in ms of the instants inside this contributor's images, that of the store column they come from (an
   * assignment's `expiresAt`); the history's `precisionMs` when absent.
   */
  readonly precisionMs?: number;
  serves(source: RelationDef['source']): boolean;
  /** The coverage type for `column` (the object's type), else undefined. */
  coverageType(object: ObjectRef): ResourceType | undefined;
  /** Rows of `object#relation` now, expired and soft-deleted ones included (liveness at T is `subjectAt`'s). */
  current(object: ObjectRef, relation: RelationName, source: RelationDef['source']): Promise<CurrentItem<TupleSubjectRef>[]>;
  currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName, source: RelationDef['source']): Promise<CurrentItem<ObjectRef>[]>;
  /**
   * Decodes a change of this kind into the edges it touches: a column `put` touches the old target and the new one.
   * Throws `StoreUnreadable` for a change it cannot decode, which makes every read of the kind a gap.
   */
  edges(change: ReplayChange): readonly HistoryEdge[];
  /**
   * Projects an image to the subject at T, or undefined when not live at T (expiry). Throws `StoreUnreadable` for an
   * image it cannot decode: the key is a gap. `read` is the read the image was found for, absent for a reverse read: a
   * contributor whose rows move under their key (a file ACL row onto another path) answers undefined for an image that
   * does not hold on it, and answers its reverse reads as gaps; one that does not place throws `StoreUnreadable` from
   * `edges` for a change whose images sit on different objects.
   */
  subjectAt(image: unknown, at: Date, read?: { readonly object: ObjectRef; readonly relation: RelationName }): TupleSubjectRef | undefined;
  /**
   * Whether a change's `edge` belongs to a read of `object`: a relation that holds on the paths under a row (a file
   * ACL row on a directory) widens it. Default: the edge's object is `object`. `reverse` reads do not consult it: a
   * contributor that defines `covers` answers `currentReverse` as a gap.
   */
  covers?(edge: HistoryEdge, object: ObjectRef): boolean;
  /**
   * The subjects of `object#relation` that follow from the object's id alone (a path's parent directory): read with no
   * history and no coverage, since they cannot change. Undefined: the relation is read from history. Throws
   * `StoreUnreadable` for an id it cannot read, which makes the read a gap. `reverse` reads do not ask it: a contributor
   * that defines `derived` answers `currentReverse` of that relation as a gap.
   */
  derived?(object: ObjectRef, relation: RelationName, source: RelationDef['source']): readonly TupleSubjectRef[] | undefined;
  /**
   * The change as `stateAt` reads it: payload and before-image in the shape `current` returns (the column kind logs
   * `{ old, new }`), or undefined when it does not touch the item. Default: the change as logged. The op must follow
   * the projected states, as `stateAt` links changes by op: a column `put` from `null` becomes an `add`, one to `null`
   * a `remove` of the old target. `source` is the read's: one changelog key can hold several columns' changes.
   */
  project?(change: ReplayChange, source: RelationDef['source']): ReplayChange | undefined;
  /**
   * The relations of `type` whose union a read of `relation` is, read in its place (the ORM's `parent` over several
   * `@Parent` columns); undefined reads the relation whole. None (`[]`) makes the read a gap, not an empty set.
   */
  parts?(type: TypeName, relation: RelationName, source: RelationDef['source']): readonly RelationName[] | undefined;
  /** Why the coverage of `type` cannot be trusted although the port claims it (a stored column fingerprint that is not this process's). Read before `coveredSince`. */
  coverageGap?(type: ResourceType | undefined): Promise<string | undefined>;
}

export interface StoredPlaceholder {
  model: string;
  store: string;
  permission: Permission;
  side: 'permit' | 'deny';
  /** The type whose rewrite holds the placeholder; a splicer that leaves it out reads the permission's first type. */
  type?: TypeName;
}

/** A stored item a change touches: the store that holds it, and its changelog key. */
export interface StoredEdge {
  store: string;
  key: string;
}

/** Replaces a `stored:<model>:<store>` placeholder of the config IR with the stored items live at T. */
export interface StoredPolicySplicer {
  readonly kind: 'rule' | 'policy';
  /** The placeholder at `type#relation`, from `parseStoredPolicyName(opaqueName)` and the IR's bindings; undefined when not this splicer's. */
  locate(opaqueName: string, type: TypeName, relation: RelationName, ir: PolicyIR): StoredPlaceholder | undefined;
  /** Rejects with `StoreUnreadable` when the store's rows cannot be read as images: the store is then a gap. */
  current(store: string): Promise<Array<{ key: string; image: unknown }>>;
  /**
   * The item a change touches; a kind's changes come from every store of it, and a store's items are only its own. Every
   * change a splicer's stores log must name its store: one that answers undefined makes every store of the kind a gap.
   */
  edge(change: ReplayChange): StoredEdge | undefined;
  splice(at: StoredPlaceholder, items: ReadonlyArray<{ key: string; state: KeyState }>, ir: PolicyIR): { term: Rewrite; caveats?: Record<string, CaveatDef>; opaque?: OpaqueRef[] };
}

/** One scope attribute leaf as the `attribute` kind logs it: `value` absent when the stored leaf does not parse. */
export interface AttributeLeafImage {
  scope: string;
  path: string;
  value?: unknown;
}

/**
 * Serves the leaves of scope attribute nodes for the captured-state check of replay: it serves values, not relations,
 * so it is no `HistoryContributor`. Changes of the kind carry `AttributeLeafImage`s.
 */
export interface AttributeHistoryContributor {
  readonly kind: 'attribute';
  /** The changelog key of the leaf at `path` of the node `scope`. */
  key(scope: ResourceRef, path: string): string;
  /** The node's leaves now, read on the primary. */
  current(scope: ResourceRef): Promise<AttributeLeafImage[]>;
  /**
   * The change as the check reads it: payload and before-image as `AttributeLeafImage`s, the shape `current` returns,
   * or null where an image names no leaf; a null before-image is read as one not logged. Default: the change as logged.
   */
  project?(change: ReplayChange): ReplayChange;
}

/** DI token of the scope attribute contributor; at most one is registered. */
export abstract class AttributeHistoryContributors implements AttributeHistoryContributor {
  abstract readonly kind: 'attribute';
  abstract key(scope: ResourceRef, path: string): string;
  abstract current(scope: ResourceRef): Promise<AttributeLeafImage[]>;
}

/** DI token of the history contributors; the packages that register them carry the `@Injectable` decorators. */
export abstract class HistoryContributors implements HistoryContributor {
  abstract readonly kind: ChangeKind;
  abstract serves(source: RelationDef['source']): boolean;
  abstract coverageType(object: ObjectRef): ResourceType | undefined;
  abstract current(object: ObjectRef, relation: RelationName, source: RelationDef['source']): Promise<CurrentItem<TupleSubjectRef>[]>;
  abstract currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName, source: RelationDef['source']): Promise<CurrentItem<ObjectRef>[]>;
  abstract edges(change: ReplayChange): readonly HistoryEdge[];
  abstract subjectAt(image: unknown, at: Date, read?: { readonly object: ObjectRef; readonly relation: RelationName }): TupleSubjectRef | undefined;
}

/** DI token of the stored-policy splicers. */
export abstract class StoredPolicySplicers implements StoredPolicySplicer {
  abstract readonly kind: 'rule' | 'policy';
  abstract locate(opaqueName: string, type: TypeName, relation: RelationName, ir: PolicyIR): StoredPlaceholder | undefined;
  abstract current(store: string): Promise<Array<{ key: string; image: unknown }>>;
  abstract edge(change: ReplayChange): StoredEdge | undefined;
  abstract splice(at: StoredPlaceholder, items: ReadonlyArray<{ key: string; state: KeyState }>, ir: PolicyIR): { term: Rewrite; caveats?: Record<string, CaveatDef>; opaque?: OpaqueRef[] };
}
