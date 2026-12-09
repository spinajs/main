import { trace } from '@opentelemetry/api';

/** The strings of SpinaAttr.CacheHit, CacheName and CacheTags; the tracing package loads the trace SDK, so a test keeps them equal instead of an import. */
export const CACHE_SPAN_ATTRIBUTES = Object.freeze({ hit: 'spina.cache.hit', name: 'spina.cache.name', tags: 'spina.cache.tags' } as const);

const MAX_TAGS = 32;

/** Marks the active span, when there is one, with the outcome of a cache read. */
export function markCacheSpan(cache: string, hit: boolean, tags: readonly string[]): void {
  trace.getActiveSpan()?.setAttributes({
    [CACHE_SPAN_ATTRIBUTES.hit]: hit,
    [CACHE_SPAN_ATTRIBUTES.name]: cache,
    [CACHE_SPAN_ATTRIBUTES.tags]: tags.slice(0, MAX_TAGS),
  });
}
