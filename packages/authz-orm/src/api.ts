import type { ResourceType } from '@spinajs/authz';

export interface ParentOptions {
  /** A NULL column means "no parent" (a root); without it `authz:ancestors-verify` reports NULLs. */
  readonly nullable?: boolean;
}

export interface OwnerOptions {
  /** A column holding the owner's principal type; without it the owner is always a `user`. */
  readonly typeColumn?: string;
}

export interface RelationOptions {
  /** A column holding the principal type; without it the relation names `user` principals. */
  readonly typeColumn?: string;
}

/** Options of `@AccessResource`. */
export interface AccessResourceDecoratorOptions {
  /** `false` keeps the relation columns of the model out of the authz changelog; replays that need them report `unreplayable`. Default true. */
  readonly changelog?: boolean;
  /** Postgres row level security from the list plans (`authz:rls`): `true` refuses what the database cannot evaluate (AUTHZ020), `'partial'` widens it (AUTHZ021). */
  readonly rls?: boolean | 'partial';
  /**
   * The table places some resources of the type and is not their register: a ref without a row exists and has no
   * parent, and deleting a row takes the resource out of its parent and forgets no grant. Default false.
   */
  readonly partial?: boolean;
}

export interface AccessResourceOptions extends AccessResourceDecoratorOptions {
  /** The `@Parent` columns of a model the package does not own. */
  readonly parents?: readonly { readonly column: string; readonly type: ResourceType }[];
  /** The `owner` column (the user whose id it holds), or the id column plus a principal type column. */
  readonly owner?: string | { readonly column: string; readonly typeColumn?: string };
  /** The `self` column: the row is the user whose id it holds. */
  readonly self?: string;
  /** Named column relations (`@Relation`) of a model the package does not own. */
  readonly relations?: Readonly<Record<string, string | { readonly column: string; readonly typeColumn?: string }>>;
}
