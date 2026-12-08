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

/** What the route's reply is, as far as its method and declared return type tell; undefined for a body. */
export function replyKindOf(r: RouteEntry): ReplyKind | undefined {
  if (r.method === 'file') return 'file';
  const members = r.returnType.text.split('|').map((m) => m.trim());
  if (members.some((m) => STREAM.has(m))) return 'stream';
  return members.every((m) => EMPTY.has(m)) ? 'empty' : undefined;
}
