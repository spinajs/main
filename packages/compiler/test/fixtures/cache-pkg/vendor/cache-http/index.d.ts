export interface ResponseCacheOptions { ttl: number | string; swr?: number | string; scope?: 'principal' | 'tenant' | 'shared'; sharedBecause?: string; vary?: readonly string[]; tags?: readonly string[]; cache?: string; store?: 'validator' }
export declare function ResponseCache(options: ResponseCacheOptions): MethodDecorator;
