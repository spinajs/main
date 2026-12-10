import type { Constructor } from '@spinajs/di';
import type { ModelBase } from './model.js';
import type { WriteHint } from './write-hints.js';

/** The relation list whose `sync()` or `update()` built a statement: the relation's property name on the owner, and the owner's model class. */
export interface RelationSyncOrigin {
  readonly relation: string;
  readonly owner: Constructor<ModelBase>;
}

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
