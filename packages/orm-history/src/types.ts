import type { ModelBase, ModelBaseClass } from '@spinajs/orm';

const OPS = ['insert', 'update', 'delete', 'soft_delete', 'restore', 'lost'] as const;

export type HistoryOp = (typeof OPS)[number];
export const HISTORY_OPS: readonly HistoryOp[] = OPS;

/** A view over a StoredAuditEvent of kind 'data'. */
export interface HistoryEntry {
  readonly seq: number;
  readonly at: Date;
  readonly entity: string;
  readonly id: string;
  readonly op: HistoryOp;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  readonly changed: readonly string[];
  readonly actor: string;
  /** The person acting through `actor` when impersonating, else null. */
  readonly onBehalfOf: string | null;
  readonly traceId: string | null;
  /** True after `forget`: `before`, `after` and `changed` are gone, everything else stays. */
  readonly redacted: boolean;
}

export interface HistoryQuery {
  /** Only entries with a `seq` above this one: the last `seq` of the previous page. */
  readonly afterSeq?: number;
  /** Default 100, at most 1000. */
  readonly limit?: number;
  readonly ops?: readonly HistoryOp[];
  readonly from?: Date;
  readonly to?: Date;
  /**
   * Keep the entries that changed at least one of these columns; inserts, deletes and redacted entries list none and
   * never match. The trail cannot filter the payload, so it is read in pages of 1000 events, one after the other, until
   * `limit` entries match or the list ends: bound a long history with `from`, `to` or `afterSeq`.
   */
  readonly changed?: readonly string[];
  /** The read needs every scope's entries, as a replay rebuilding rows does; inside a tenant scope tenancy-orm refuses it instead of confining it. */
  readonly allScopes?: true;
}

export type AsOf =
  | { readonly state: 'present'; readonly row: Readonly<Record<string, unknown>>; readonly seq: number }
  | { readonly state: 'absent'; readonly seq: number | null }
  | { readonly state: 'redacted'; readonly seq: number }
  | { readonly state: 'unknown' };

/** What `Model.history()` returns on a marked model, and `historyOf(Model)` on any tracked one. */
export interface ModelHistory {
  of(id: string | number | bigint, query?: HistoryQuery): Promise<readonly HistoryEntry[]>;
  asOf(id: string | number | bigint, at: Date): Promise<AsOf>;
  since(seq: number, query?: HistoryQuery): Promise<readonly HistoryEntry[]>;
  /**
   * Row changes of this model made by `actor` (a principal key as the trail stores it, `user:42`), by `seq`. With
   * `changed`, every event of the actor on the model is read until `limit` entries match: bound it with `from` or `to`.
   */
  byActor(actor: string, query?: HistoryQuery): Promise<readonly HistoryEntry[]>;
  forget(id: string | number | bigint): Promise<number>;
  /**
   * For each distinct id, its entry with the highest `seq` at or before `at` (inclusive); an id without one is absent, and
   * the map holds asked ids only, each with its own entry. Row entries only, no `lost` marker and no erasure record; a forgotten row's entry comes
   * back redacted. One read of the trail per id; an id no row can have (`'01'` of an integer key) is absent without one.
   * Absent is not "no row": the row may be older than its tracking, or retention pruned its entries; read
   * `HistoryCoverage.since()` after these entries to tell. Throws `HistoryConfigError` when the trail's `subject_id`
   * ignores trailing spaces and the last 1000 entries it matches for an id are another id's.
   */
  latestBefore(ids: readonly string[], at: Date): Promise<ReadonlyMap<string, HistoryEntry>>;
  /** For each id, its last entry: `latestBefore` without an instant. */
  latest(ids: readonly string[]): Promise<ReadonlyMap<string, HistoryEntry>>;
  /**
   * The current rows of `ids`, read on the primary, each as the `after` of an entry written for it reads back from the
   * trail: the same columns, masks and value encoding. An id matches by its exact key text; one without a row is absent.
   * Read without the model: a soft-deleted row is returned, no authz filter and no read audit apply, and a tenant model
   * needs a tenant scope.
   */
  current(ids: readonly string[]): Promise<ReadonlyMap<string, Readonly<Record<string, unknown>>>>;
  /**
   * At most `limit` current rows whose columns equal `where` now, in primary-key order, encoded and read as `current`
   * does; a map of `limit` rows may leave more out. A value is a string, a finite number or null (matches NULL); one the
   * column's type cannot hold matches nothing, and a string or a number matches a text column only as written, whatever its
   * collation, reading on in pages that double up to 1000 rows. Only columns history records may be named.
   */
  currentWhere(where: Readonly<Record<string, unknown>>, limit: number): Promise<ReadonlyMap<string, Readonly<Record<string, unknown>>>>;
}

/** What `row.history()` and `historyOf(row)` return: the history of one row, bound to its primary key. */
export interface RowHistory {
  /** This row's entries, oldest first; same filters and limits as `Model.history().of(id, query)`. */
  entries(query?: HistoryQuery): Promise<readonly HistoryEntry[]>;
  asOf(at: Date): Promise<AsOf>;
  forget(): Promise<number>;
}

/** The static member a model marked with `@History()` declares: `declare static history: TrackedModel['history'];` */
export interface TrackedModel {
  history(): ModelHistory;
}

/** The instance member it declares: `declare history: TrackedRow['history'];` */
export interface TrackedRow {
  history(): RowHistory;
}

/** Implemented by `read.ts`; the members `@History()` installs on a model, and `historyOf`, forward to it. */
export abstract class ModelHistorySource {
  abstract of(model: ModelBaseClass): ModelHistory;
  abstract ofRow(row: ModelBase): RowHistory;
}
