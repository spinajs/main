import type { Constructor } from '@spinajs/di';
import type { ModelBase } from '@spinajs/orm';

export interface CacheableOptions { readonly ttl?: number | string; readonly partitionBy?: readonly string[]; readonly cache?: string }
export declare function Cacheable(options?: CacheableOptions): ClassDecorator;
export declare function registerCacheable(model: Constructor<ModelBase>, options?: CacheableOptions): void;
