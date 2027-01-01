import type { RouteEntry } from './types.js';

/**
 * Route path rules shared by the `@spinajs/http` router and the manifest compiler, so the
 * path a route is served at and the `fullPath` the manifest records cannot drift apart.
 *
 * Parts are joined as written: a leading slash in a route or base path yields `//`, which
 * Express does not collapse (`@Get('/x')` under `users` is served at `/users//x`).
 */
export function routeFullPath(basePath: string, path: string | undefined, handler: string): string {
  if (!path) return `/${basePath}/${handler}`;
  if (path === '/') return `/${basePath}`;
  if (basePath === '/') return `/${path}`;
  return `/${basePath}/${path}`;
}

// A loop, not a `/+$` regex: that backtracks on a long run of slashes inside the path.
function withoutOuterSlashes(path: string, leading: boolean): string {
  let start = 0;
  let end = path.length;
  while (leading && start < end && path[start] === '/') start++;
  while (end > start && path[end - 1] === '/') end--;
  return path.slice(start, end);
}

/**
 * The path a request reaches a registered route at. The router matches a non-strict route with its trailing
 * slashes removed (`loosen` in `router/lib/layer.js`), so `//` (`@BasePath('/')` + `@Get('/')`) answers at `/`
 * and a request for `//` is a 404. Apply it after `withRoutePrefix`.
 */
export function servedPath(registered: string): string {
  return withoutOuterSlashes(registered, false) || '/';
}

/** The base a controller's routes are mounted under: `@BasePath` when set, else the lower-cased class name. */
export function controllerMountPath(basePath: string | null | undefined, className: string): string {
  return basePath ? basePath : className.toLowerCase();
}

/** A base path read from configuration (`@BasePath({ config, default })`) is used without its outer slashes. */
export function configuredMountPath(value: string): string {
  return withoutOuterSlashes(value.trim(), true) || '/';
}

/** Applies `http.controllers.route.prefix`; an empty prefix leaves the path unchanged. */
export function withRoutePrefix(prefix: string | undefined, path: string): string {
  return prefix ? `/${prefix}${path}` : path;
}

/** The id of a route, `GET /users/:id`: its key in a manifest diff and its `id` in the `entryPoints` of `authz` and `tenancy`. */
export const routeKey = (r: RouteEntry): string => `${r.method.toUpperCase()} ${r.fullPath}`;
