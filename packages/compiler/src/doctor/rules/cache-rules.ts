import type { ControllerEntry, Diagnostic, RouteEntry } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';
import { cacheControlOptions, effectiveCacheControl, replyKindOf, routeCacheDeclarations } from './cache-declarations.js';
import type { CacheDeclarationKind, ReplyKind } from './cache-declarations.js';
import { reportedAt, routeName } from './inherited.js';

function methodNames(methods: readonly string[]): string {
  const names = methods.map((m) => m.toUpperCase());
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
}

function problemOf(type: string, kind: CacheDeclarationKind, r: RouteEntry, reply: ReplyKind | undefined): string | undefined {
  if (!kind.methods.includes(r.method)) return `on a ${r.method.toUpperCase()} route, where it never runs: ${type} mounts on ${methodNames(kind.methods)} routes only`;
  if (reply === 'empty') return `but returns nothing (${r.returnType.text}): a reply without a body, or one the action writes to res itself, has nothing to cache`;
  if (reply === 'stream') return `but returns a stream (${r.returnType.text}), which no cache keeps`;
  if (reply === 'file' && !kind.files) return `but answers with a file, which ${type} does not cache`;
  return undefined;
}

function misplaced(c: ControllerEntry, r: RouteEntry): Diagnostic[] {
  const reply = replyKindOf(r);
  return routeCacheDeclarations(r).flatMap(({ ref, kind }) => {
    const problem = problemOf(ref.type, kind, r, reply);
    return problem ? [diagnostic('CACHE001', 'warning', `${routeName(c, r)} declares ${ref.type} ${problem}.`, reportedAt(c, r))] : [];
  });
}

export const misplacedCacheDeclaration: DoctorRule = {
  code: 'CACHE001',
  describe: 'A cache declaration on a route sits where it works: on a method it mounts on, for a route that returns a body',
  run(manifest) {
    return manifest.controllers.flatMap((c) => c.routes.flatMap((r) => misplaced(c, r)));
  },
};

type Declares = Pick<RouteEntry, 'middlewares'>;

const guarded = (x: Pick<RouteEntry, 'policies' | 'access'>): boolean => x.policies.length > 0 || (x.access?.length ?? 0) > 0;

// NoStore sets Cache-Control before CacheControl's onAfter, which then keeps it
const noStore = (x: Declares): boolean => x.middlewares.some((m) => m.type === 'NoStore');

// both a route's and its controller's CacheControl add their vary to the reply, whichever sets Cache-Control
function namesVary(x: Declares): boolean {
  const ref = x.middlewares.find((m) => m.type === 'CacheControl');
  return ref !== undefined && cacheControlOptions(ref)?.vary !== undefined;
}

/** `public` and no `vary` on a route whose reply depends on who asks. */
function sharedAcrossUsers(c: ControllerEntry, r: RouteEntry): boolean {
  if (noStore(r) || noStore(c)) return false;
  const ref = effectiveCacheControl(c, r);
  const options = ref === undefined ? undefined : cacheControlOptions(ref);
  return options?.public === true && !namesVary(r) && !namesVary(c) && (guarded(r) || guarded(c));
}

export const publicWithoutVary: DoctorRule = {
  code: 'CACHE004',
  describe: 'A route cached as public by CacheControl that has @Access or @Policy names the request headers its reply depends on (vary)',
  run(manifest) {
    return manifest.controllers.flatMap((c) =>
      c.routes
        .filter((r) => sharedAcrossUsers(c, r))
        .map((r) =>
          diagnostic(
            'CACHE004',
            'warning',
            `${routeName(c, r)} is cached as public by CacheControl and has @Access or @Policy, but names no vary: a shared cache may hand one user's reply to another. Name the request headers the reply depends on (vary: ['Cookie']), vary: [] when it is the same for everyone allowed, or declare private: true.`,
            reportedAt(c, r),
          ),
        ),
    );
  },
};
