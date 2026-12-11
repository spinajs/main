import type { ControllerEntry, MiddlewareRef, RouteEntry } from '@spinajs/manifest';

export interface CacheDeclarationKind {
  /** Route methods the middleware mounts on; on any other it never runs. */
  readonly methods: readonly RouteEntry['method'][];
  /** Whether a file reply is something it caches. */
  readonly files: boolean;
}

/** Route middlewares that declare caching, by the type the manifest records for them (`MiddlewareRef.type`). */
export const CACHE_DECLARATIONS: ReadonlyMap<string, CacheDeclarationKind> = new Map<string, CacheDeclarationKind>([
  ['CacheControl', { methods: ['get', 'head', 'file'], files: true }],
  ['ResponseCacheMiddleware', { methods: ['get', 'head'], files: false }],
]);

export interface CacheDeclaration {
  readonly ref: MiddlewareRef;
  readonly kind: CacheDeclarationKind;
}

/** The cache declarations on the route itself, in source order. */
export function routeCacheDeclarations(r: RouteEntry): CacheDeclaration[] {
  return r.middlewares.flatMap((ref) => {
    const kind = CACHE_DECLARATIONS.get(ref.type);
    return kind ? [{ ref, kind }] : [];
  });
}

/** The `CacheControl` that answers for a route: its own, else its controller's; the route's `onAfter` runs first and keeps its value. */
export function effectiveCacheControl(c: ControllerEntry, r: RouteEntry): MiddlewareRef | undefined {
  if (!CACHE_DECLARATIONS.get('CacheControl')?.methods.includes(r.method)) return undefined;
  return r.middlewares.find((m) => m.type === 'CacheControl') ?? c.middlewares.find((m) => m.type === 'CacheControl');
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The options object of a `CacheControl` reference, `{}` without one; undefined when the build could not read the arguments. */
export function cacheControlOptions(ref: MiddlewareRef): Record<string, unknown> | undefined {
  if (ref.options === undefined) return undefined;
  const options = ref.options[1];
  if (options === undefined) return {};
  return isRecord(options) ? options : undefined;
}

export type ReplyKind = 'empty' | 'stream' | 'file';

const EMPTY: ReadonlySet<string> = new Set(['void', 'undefined', 'null', 'never', 'NoContent']);
// an http Response subclass (FileResponse, SseResponse) is recorded as the bare `Response`, so only Node's stream classes are known here
const STREAM: ReadonlySet<string> = new Set(['Stream', 'Readable', 'Duplex', 'Transform', 'PassThrough', 'ReadStream']);

/** The members of a union type text, split at its top level only, so a `|` inside type arguments or parentheses stays in its member. */
function unionMembers(text: string): string[] {
  const members: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if ('<([{'.includes(ch)) depth++;
    // the `>` of an arrow `=>` closes nothing
    else if (')]}'.includes(ch) || (ch === '>' && text.charAt(i - 1) !== '=')) depth--;
    else if (ch === '|' && depth === 0) {
      members.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  members.push(text.slice(start).trim());
  return members;
}

/** What the route's reply is, as far as its method and declared return type tell; undefined for a body. */
export function replyKindOf(r: RouteEntry): ReplyKind | undefined {
  if (r.method === 'file') return 'file';
  const members = unionMembers(r.returnType.text);
  if (members.some((m) => STREAM.has(m))) return 'stream';
  return members.every((m) => EMPTY.has(m)) ? 'empty' : undefined;
}

/** `@ResponseCache` of `@spinajs/cache-http`, by the type the manifest records for it. */
export const RESPONSE_CACHE = 'ResponseCacheMiddleware';

/** The options of a `@ResponseCache` reference; undefined for another type or when the build could not read them. */
export function responseCacheOptions(ref: MiddlewareRef): Record<string, unknown> | undefined {
  if (ref.type !== RESPONSE_CACHE) return undefined;
  const options = ref.decoratorArgs?.[0];
  return isRecord(options) ? options : undefined;
}

/** The scope of the route's `@ResponseCache` when it keeps the reply for a tenant or for everyone. */
export function sharedResponseScope(r: RouteEntry): 'tenant' | 'shared' | undefined {
  for (const ref of r.middlewares) {
    const scope = responseCacheOptions(ref)?.scope;
    if (scope === 'tenant' || scope === 'shared') return scope;
  }
  return undefined;
}

/** A `@ResponseCache` of the route whose options the build could not read, so its scope is unknown. */
export const unreadResponseCache = (r: RouteEntry): boolean => r.middlewares.some((ref) => ref.type === RESPONSE_CACHE && responseCacheOptions(ref) === undefined);

/** `@Access(…, { fields })` on the route or its class: the build records it as `AuthzFieldsMiddleware`. */
export const redactsFields = (c: ControllerEntry, r: RouteEntry): boolean => [...r.middlewares, ...c.middlewares].some((m) => m.type === 'AuthzFieldsMiddleware');
