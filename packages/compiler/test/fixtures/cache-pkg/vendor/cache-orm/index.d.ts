import type { Constructor } from '@spinajs/di';
import type { ModelBase } from '@spinajs/orm';

export interface CacheableOptions { readonly ttl?: number | string; readonly partitionBy?: readonly string[]; readonly cache?: string }
export declare function Cacheable(options?: CacheableOptions): ClassDecorator;
export declare function registerCacheable(model: Constructor<ModelBase>, options?: CacheableOptions): void;

export interface CacheQueryOptions { readonly ttl: number | string; readonly swr?: number | string; readonly tags?: readonly string[]; readonly cache?: string; readonly consistency?: 'eventual' | 'strict' }

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /** @spinajs cache-query */
    cache(options: CacheQueryOptions): this;
  }
}
