import type { Constructor } from '@spinajs/di';
import type { ISelectQueryBuilder, ModelBase } from '@spinajs/orm';

export type TransparencyRefusal = 'opaque' | 'untracked' | 'merged';

export interface TransparencyDeclaration {
  readonly ttl?: string;
  readonly partitionBy?: readonly string[];
}

/** The query cache under test, as the suite drives it; this package imports no query cache. */
export interface CacheTransparencySubject {
  /** Asks the query cache for `query` (with `@spinajs/cache-orm`: `query.cache({ ttl })`). */
  cache<Q extends ISelectQueryBuilder<unknown>>(query: Q, ttl: string): Q;
  /**
   * Declares a model of the suite cacheable (with `@spinajs/cache-orm`: `registerCacheable`). The suite calls it before it
   * boots its app, every run with the same declaration.
   */
  declare(model: Constructor<ModelBase>, declaration: TransparencyDeclaration): void;
  /** The refusal `error` is, or undefined for any other error, which fails the run. */
  refusal(error: unknown): TransparencyRefusal | undefined;
  /** Cache hits counted so far. */
  hits?(): number;
  /**
   * Reads `query` through `cache().wrap()` under its statement's key and tags (with `@spinajs/cache-orm`: `SelectCachePlanner.plan()`,
   * `statementKey`). After its first call it must reach the cache before it first awaits: the overlap step lets the
   * held read go right after a second call returned, with no timer between.
   */
  readonly wrap?: (query: ISelectQueryBuilder<unknown>, ttl: string) => Promise<unknown>;
}
