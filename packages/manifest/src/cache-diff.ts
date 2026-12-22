import { canonicalize } from './hash.js';
import type { CacheModelEntry, ControllerEntry, Manifest, MiddlewareRef, RouteEntry } from './types.js';

export interface CacheChange { kind: 'added' | 'removed' | 'changed'; id: string; breaking: boolean; detail: string }

/** Route middlewares that declare caching, by the type the manifest records; `ResponseCacheMiddleware` is `@ResponseCache` of `@spinajs/cache-http`. */
export const CACHE_DECLARATION_TYPES: readonly string[] = ['CacheControl', 'NoStore', 'ResponseCacheMiddleware'];

type Facet = readonly [name: string, of: (entry: CacheModelEntry) => string];

const FACETS: readonly Facet[] = [
  ['ttl', (e) => (e.ttl === undefined ? 'none' : String(e.ttl))],
  ['partitionBy', (e) => (e.partitionBy?.length ? e.partitionBy.join(', ') : 'none')],
  ['cache', (e) => e.cache ?? 'default'],
];

const describeModel = (entry: CacheModelEntry): string => FACETS.map(([name, of]) => `${name} ${of(entry)}`).join(', ');

function modelChanges(base: readonly CacheModelEntry[], head: readonly CacheModelEntry[]): CacheChange[] {
  const before = new Map(base.map((e) => [e.model, e]));
  const after = new Map(head.map((e) => [e.model, e]));
  const out: CacheChange[] = [];
  for (const model of before.keys()) {
    if (!after.has(model)) out.push({ kind: 'removed', id: `model ${model}`, breaking: false, detail: 'no longer cacheable: its writes bump no tags, and .cache() on a statement that reads it throws CacheUntrackedTable' });
  }
  for (const [model, entry] of after) {
    const old = before.get(model);
    if (old === undefined) {
      out.push({ kind: 'added', id: `model ${model}`, breaking: false, detail: `now cacheable (${describeModel(entry)})` });
      continue;
    }
    const moved = FACETS.filter(([, of]) => of(old) !== of(entry)).map(([name, of]) => `${name} changed from ${of(old)} to ${of(entry)}`);
    if (moved.length > 0) out.push({ kind: 'changed', id: `model ${model}`, breaking: false, detail: moved.join('; ') });
  }
  return out;
}

function describeRef(ref: MiddlewareRef): string {
  const name = ref.type === 'ResponseCacheMiddleware' ? 'ResponseCache' : ref.type;
  const args = ref.decoratorArgs ?? ref.options;
  return `${name}(${args === undefined ? '?' : canonicalize(args).slice(1, -1)})`;
}

/** The cache declarations a route answers with: its controller's, then its own, in source order. */
const declarationsOf = (c: ControllerEntry, r: RouteEntry): string =>
  [...c.middlewares, ...r.middlewares]
    .filter((m) => CACHE_DECLARATION_TYPES.includes(m.type))
    .map(describeRef)
    .join(', ');

export const routeKey = (r: RouteEntry): string => `${r.method.toUpperCase()} ${r.fullPath}`;

function routeChange(id: string, before: string | undefined, now: string): CacheChange | undefined {
  if (before === undefined) return now ? { kind: 'added', id, breaking: false, detail: `declares ${now}` } : undefined;
  if (before === now) return undefined;
  if (!before) return { kind: 'added', id, breaking: false, detail: `now declares ${now}` };
  if (!now) return { kind: 'removed', id, breaking: false, detail: `no longer declares ${before}` };
  return { kind: 'changed', id, breaking: false, detail: `cache declaration changed from ${before} to ${now}` };
}

/** A route that disappears is a row of the `routes` section, so only the head is walked. */
function routeChanges(base: Manifest, head: Manifest): CacheChange[] {
  const before = new Map(base.controllers.flatMap((c) => c.routes.map((r) => [routeKey(r), declarationsOf(c, r)] as const)));
  return head.controllers.flatMap((c) => c.routes.flatMap((r) => routeChange(routeKey(r), before.get(routeKey(r)), declarationsOf(c, r)) ?? []));
}

/** The cache rows of a manifest diff: cacheable models, and routes whose cache declarations moved. */
export function cacheChanges(base: Manifest, head: Manifest): CacheChange[] {
  return [...modelChanges(base.cacheModels ?? [], head.cacheModels ?? []), ...routeChanges(base, head)];
}
