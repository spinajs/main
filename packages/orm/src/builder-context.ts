import type { Constructor } from '@spinajs/di';
import type { ModelBase } from './model.js';
import type { IQueryStatement } from './statements.js';
import type { WriteHint } from './write-hints.js';

/** The relation list whose `sync()` or `update()` built a statement: the relation's property name on the owner, and the owner's model class. */
export interface RelationSyncOrigin {
  readonly relation: string;
  readonly owner: Constructor<ModelBase>;
}

/** A principal-scoped filter described for a result cache: its rows stay right for `key` until a tag is bumped or `ttlMs` passes. */
export interface DescribedRead {
  readonly kind: 'read';
  /** Who the rows were filtered for, and everything else the filter rests on that the SQL does not show. */
  readonly key: string;
  readonly tags: readonly string[];
  /** Above 0. */
  readonly ttlMs: number;
  /** The filter's statements at the top level of the builder; a read set describes the statement without them. */
  readonly statements: readonly IQueryStatement[];
}

/** `refused`: no run of the statement can be described, so caching it is a programming error; `uncached`: this run cannot be. */
export interface UndescribedRead {
  readonly kind: 'refused' | 'uncached';
  readonly reason: string;
}

export type PrincipalRead = DescribedRead | UndescribedRead;

/**
 * What a query builder carries besides its statements: `builder.Context`. A package adds its member with
 * `declare module '@spinajs/orm' { interface BuilderContext { name?: T } }` and reads and writes it in place.
 * `clone()` copies the object one level deep, so a member is shared with a clone: replace it, never edit it, and
 * declare its type `readonly`.
 */
export interface BuilderContext {
  /**
   * Set on the statements a relation list's `sync()` or `update()` builds itself. It is there in the `sync()` callback
   * and from `beforeQueryExecution` on, not in `afterQueryCreation`: that hook runs inside the builder's constructor.
   */
  relationSync?: RelationSyncOrigin;

  /** The rows this write changes, set by the code that holds them before the statement runs; undefined when nobody did. */
  writeHints?: readonly WriteHint[];

  /**
   * The packages whose filter on this statement depends on who is asking, in the order they first marked it; undefined
   * when none did. A result cache must not serve what such a statement returned for one principal to another.
   */
  principalScopes?: readonly string[];

  /**
   * What each source of `principalScopes` read when it filtered this builder, written by that source in its before hook;
   * a source without an entry here did not describe its filter. The ORM does not copy it to a statement that embeds
   * this builder: a cache that keeps such rows per principal must combine the reads of a statement and its
   * sub-queries itself.
   */
  principalReads?: Readonly<Record<string, PrincipalRead>>;

  /** Set by the ORM on the statement of an instance write, which runs row hooks instead of the bulk pair. */
  instanceWrite?: true;

  /**
   * Set by the code that built a statement on rows no scope can confine, such as an audit trail's table, which holds the
   * events of every tenant: its name, for the refusal. A package that confines statements to a scope refuses such a
   * statement inside a narrower one instead of letting it read or change every scope's rows.
   */
  unconfined?: string;

  /**
   * Set by the code that built a statement on a table whose rows each record, in this column, the scope they were
   * written in, such as an audit trail's `tenant`. A package that confines statements to a scope filters such a
   * statement to the rows of a narrower one instead of refusing it. `unconfined`, when also set, wins.
   */
  scopedBy?: string;
}
