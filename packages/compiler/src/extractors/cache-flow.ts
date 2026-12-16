import type { AuthzSection, ControllerEntry, RouteEntry } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { diagnostic } from '../doctor/rule.js';
import { responseCacheOptions } from '../doctor/rules/cache-declarations.js';
import { reportedAt, routeName } from '../doctor/rules/inherited.js';
import type { AuthzEffect } from '../flow/authz-effects.js';
import { flowPassOf, pathText } from './authz-flow.js';
import { routeEntryId } from './authz.js';

interface CachedRoute {
  readonly c: ControllerEntry;
  readonly r: RouteEntry;
  readonly scope: string;
}

/** Routes with a `@ResponseCache` whose options the build read, of any scope, by entry point id. */
function cachedRoutes(controllers: readonly ControllerEntry[]): Map<string, CachedRoute> {
  const out = new Map<string, CachedRoute>();
  for (const c of controllers) {
    for (const r of c.routes) {
      const options = r.middlewares.map((ref) => responseCacheOptions(ref)).find((o) => o !== undefined);
      if (options !== undefined) out.set(routeEntryId(r), { c, r, scope: typeof options.scope === 'string' ? options.scope : 'principal' });
    }
  }
  return out;
}

const isScopedRead = (e: AuthzEffect): boolean => e.scoped === 'accessible' && (e.kind === 'read-many' || e.kind === 'read-one');

function messageOf(route: CachedRoute, model: string, path: string): string {
  const widened = route.scope === 'principal' ? '' : `, and with scope '${route.scope}' the first caller's rows reach every caller`;
  return `${routeName(route.c, route.r)} is cached by @ResponseCache (scope '${route.scope}') but reaches a read filtered per principal by .accessible() (${model}); path: ${path}. With @spinajs/cache-http/orm imported, the response cache keeps nothing for such a request (no stored reply, no 304 before the action), with any scope and also with named tags, and logs one warning per route. Without that import the reply is kept and outlives a permission change by up to its ttl + swr${widened}: import '@spinajs/cache-http/orm' in the app entry (safe, but this warning stays), or remove @ResponseCache from the route.`;
}

/**
 * CACHE010. A step cannot reuse the walk of `engine:authz` (each step's `once` is its own), so this one walks again, only the
 * routes with a readable `@ResponseCache`.
 */
export function reportSharedScopedReads(ctx: ExtractorContext, controllers: ControllerEntry[], entryPoints: AuthzSection['entryPoints']): void {
  const cached = cachedRoutes(controllers);
  const entries = entryPoints.filter((e) => e.kind === 'route' && cached.has(e.id));
  if (entries.length === 0) return;
  const pass = flowPassOf(ctx, ctx.sourceFiles, entries, { controllers, socketControllers: [] });
  const done = new Set<string>();
  for (const { entry, fn } of pass.roots) {
    if (done.has(entry.id)) continue;
    done.add(entry.id);
    const route = cached.get(entry.id);
    const read = pass.summaries.get(fn)?.effects.find(isScopedRead);
    if (route !== undefined && read !== undefined) ctx.diagnostics.push(diagnostic('CACHE010', 'warning', messageOf(route, read.model, pathText(pass.graph, fn, read.path)), reportedAt(route.c, route.r)));
  }
}
