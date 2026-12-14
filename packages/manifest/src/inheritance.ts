import { configuredMountPath, controllerMountPath, routeFullPath, servedPath } from './route-path.js';
import type { ControllerEntry, ParamEntry, PolicyRef, RouteEntry, SocketCommandEntry, SocketControllerEntry, SocketEventEntry, SourceRef } from './types.js';
import { IDEMPOTENCY_MIDDLEWARE, idempotencyOf } from './route-idempotency.js';

const ACCESS_POLICY = 'AccessPolicy';
const FIELDS_MIDDLEWARE = 'AuthzFieldsMiddleware';
const SOCKET_ACCESS_POLICY = 'SocketAccessPolicy';

// A fragment written before the socket group had its own name carries `AccessPolicy` there.
const isSocketAccessGroup = (group: PolicyRef[]): boolean => group[0]?.type === SOCKET_ACCESS_POLICY || group[0]?.type === ACCESS_POLICY;

/** What a subclass declares on a method it redeclares; `route` is set when the method carries a verb decorator. */
export interface RouteOverride {
  handler: string;
  route?: RouteEntry;
  /** The redeclared method's decorated params, also when `route` is set (`route.params` is not read). Merged by index. */
  params: ParamEntry[];
  policies: PolicyRef[][];
  middlewares: RouteEntry['middlewares'];
  access?: string[];
  allowAnonymous?: boolean;
  public?: string;
  doc?: RouteEntry['doc'];
  source: SourceRef;
}

const isAccessGroup = (group: PolicyRef[]): boolean => group[0]?.type === ACCESS_POLICY;

// `@Access` splices the inherited access group out before it pushes its own (authz-http access/decorators.ts).
export function inheritPolicies(inherited: PolicyRef[][], own: PolicyRef[][]): PolicyRef[][] {
  const kept = own.some(isAccessGroup) ? inherited.filter((g) => !isAccessGroup(g)) : inherited;
  return [...kept, ...own];
}

// `@Idempotent` replaces the route's existing IdempotencyMiddleware in place rather than nesting a second gate (http decorators.ts).
// Of stacked own ones the top is applied last, so it is the one that stays.
function replaceIdempotency(inherited: RouteEntry['middlewares'], own: RouteEntry['middlewares']): RouteEntry['middlewares'] {
  const ownGate = own.find((m) => m.type === IDEMPOTENCY_MIDDLEWARE);
  const at = inherited.findIndex((m) => m.type === IDEMPOTENCY_MIDDLEWARE);
  if (!ownGate || at < 0) return [...inherited, ...own];
  return [...inherited.map((m, i) => (i === at ? ownGate : m)), ...own.filter((m) => m.type !== IDEMPOTENCY_MIDDLEWARE)];
}

export function inheritMiddlewares(inherited: RouteEntry['middlewares'], own: RouteEntry['middlewares']): RouteEntry['middlewares'] {
  const merged = replaceIdempotency(inherited, own);
  const firstFields = merged.findIndex((m) => m.type === FIELDS_MIDDLEWARE);
  return merged.filter((m, i) => m.type !== FIELDS_MIDDLEWARE || i === firstFields);
}

const mountPathOf = (basePath: string | null, basePathConfig: string | undefined, className: string): string =>
  basePathConfig && basePath ? configuredMountPath(basePath) : controllerMountPath(basePath, className);

// `Parameter()` decorating an index again patches its kind, options and schemas but keeps the base's `RuntimeType`.
function redecorated(base: ParamEntry, own: ParamEntry): ParamEntry {
  const { ref: _ownRef, refProblem: _ownProblem, ...contract } = own.runtimeType;
  const { ref, refProblem } = base.runtimeType;
  return { ...own, runtimeType: { ...contract, ...(ref ? { ref } : {}), ...(refProblem !== undefined ? { refProblem } : {}) } };
}

function mergeParams(inherited: ParamEntry[], own: ParamEntry[]): ParamEntry[] {
  const byIndex = new Map(inherited.map((p) => [p.index, p]));
  for (const p of own) {
    const base = byIndex.get(p.index);
    byIndex.set(p.index, base ? redecorated(base, p) : p);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** Follows `returnType`: a redeclared verb route that returns no page is not paginated. */
function inheritedPagination(inherited: RouteEntry, declared: RouteEntry | undefined): Pick<RouteEntry, 'pagination'> {
  const pagination = declared ? declared.pagination : inherited.pagination;
  return pagination ? { pagination } : {};
}

/** Without an own gate the inherited value stays, through `...rest` of `overriddenRoute`. */
function ownIdempotency(override: RouteOverride): Pick<RouteEntry, 'idempotency'> {
  const idempotency = idempotencyOf(override.middlewares);
  return idempotency ? { idempotency } : {};
}

function overriddenRoute(inherited: RouteEntry, override: RouteOverride): RouteEntry {
  const declared = override.route;
  const access = override.access ?? inherited.access;
  const reason = override.public ?? inherited.public;
  const doc = override.doc ?? inherited.doc;
  const { pagination: _inherited, ...rest } = inherited;
  return {
    ...rest,
    method: declared?.method ?? inherited.method,
    path: declared?.path ?? inherited.path,
    params: mergeParams(inherited.params, override.params),
    returnType: declared?.returnType ?? inherited.returnType,
    ...inheritedPagination(inherited, declared),
    policies: inheritPolicies(inherited.policies, override.policies),
    middlewares: inheritMiddlewares(inherited.middlewares, override.middlewares),
    ...(access ? { access } : {}),
    ...(override.allowAnonymous || inherited.allowAnonymous ? { allowAnonymous: true } : {}),
    ...(reason !== undefined ? { public: reason } : {}),
    ...ownIdempotency(override),
    ...(doc ? { doc } : {}),
    source: override.source,
  };
}

/**
 * `own` with everything `ancestor` (already effective for its own chain) contributes, as the runtime collapses the
 * controller descriptor: inherited routes first and in their order, a redeclared one in its inherited place.
 */
export function inheritController(ancestor: ControllerEntry, own: ControllerEntry, overrides: readonly RouteOverride[]): ControllerEntry {
  const declaresPath = own.basePath !== null;
  const basePath = declaresPath ? own.basePath : ancestor.basePath;
  const basePathConfig = declaresPath ? own.basePathConfig : ancestor.basePathConfig;
  const mountPath = mountPathOf(basePath, basePathConfig, own.className);
  const at = (r: RouteEntry): RouteEntry => ({ ...r, fullPath: servedPath(routeFullPath(mountPath, r.path, r.handler)) });

  const overrideOf = new Map(overrides.map((o) => [o.handler, o]));
  const inherited = ancestor.routes.map((r) => {
    const override = overrideOf.get(r.handler);
    return at({ ...(override ? overriddenRoute(r, override) : r), inheritedFrom: r.inheritedFrom ?? ancestor.id });
  });
  const inheritedHandlers = new Set(ancestor.routes.map((r) => r.handler));
  const access = own.access ?? ancestor.access;
  const reason = own.public ?? ancestor.public;

  return {
    ...own,
    basePath,
    ...(basePathConfig ? { basePathConfig } : {}),
    mountPath,
    policies: inheritPolicies(ancestor.policies, own.policies),
    middlewares: inheritMiddlewares(ancestor.middlewares, own.middlewares),
    ...(access ? { access } : {}),
    ...(own.allowAnonymous || ancestor.allowAnonymous ? { allowAnonymous: true } : {}),
    ...(reason !== undefined ? { public: reason } : {}),
    routes: [...inherited, ...own.routes.filter((r) => !inheritedHandlers.has(r.handler)).map(at)],
    bases: [ancestor.id, ...(ancestor.bases ?? [])],
  };
}

/** A redeclared handler starts from a copy of the base's handler descriptor (http-socket `detachInheritedHandlers`), so it keeps that handler's guards. */
function redeclared(mine: SocketCommandEntry, base: SocketControllerEntry): SocketCommandEntry {
  const parent = mine.inheritedFrom === undefined ? base.commands.find((c) => c.handler === mine.handler) : undefined;
  if (!parent) return mine;
  const { access, policies } = inheritedGuards(mine, parent);
  const fields = mine.access ? mine.fields : parent.fields;
  return { ...mine, ...(access ? { access } : {}), ...(fields ? { fields } : {}), policies };
}

/**
 * http-socket keys handlers by method. A base entry without the event `handler` (an older fragment, or a dependency's
 * served controller without bases, whose `handler` the compiler drops) can only match by name.
 */
const sameEventHandler = (a: SocketEventEntry, b: SocketEventEntry): boolean => (a.handler !== undefined && b.handler !== undefined ? a.handler === b.handler : a.name === b.name);

function redeclaredEvent(mine: SocketEventEntry, base: SocketControllerEntry): SocketEventEntry {
  const parent = mine.inheritedFrom === undefined ? base.events.find((e) => sameEventHandler(e, mine)) : undefined;
  if (!parent) return mine;
  const { access, policies } = inheritedGuards(mine, parent);
  return { ...mine, ...(access ? { access } : {}), ...(policies.length ? { policies } : {}) };
}

function inheritedGuards(mine: { access?: string[]; policies?: PolicyRef[][] }, parent: { access?: string[]; policies?: PolicyRef[][] }): { access?: string[]; policies: PolicyRef[][] } {
  const own = mine.policies ?? [];
  const present = new Set(own.map((g) => JSON.stringify(g)));
  const policies = [...(parent.policies ?? []).filter((g) => (mine.access === undefined || !isSocketAccessGroup(g)) && !present.has(JSON.stringify(g))), ...own];
  const access = mine.access ?? parent.access;
  return { ...(access ? { access } : {}), policies };
}

/** Each base's class middlewares before the subclass's own; omitted when there are none. */
function inheritSocketMiddlewares(entry: SocketControllerEntry, bases: readonly SocketControllerEntry[]): Pick<SocketControllerEntry, 'middlewares'> {
  let middlewares = entry.middlewares ?? [];
  for (const base of bases) {
    // Skipped when already there, like the policy groups: an entry that carries its bases merges to itself.
    const mounted = new Set(middlewares.map((m) => JSON.stringify(m)));
    middlewares = [...(base.middlewares ?? []).filter((m) => !mounted.has(JSON.stringify(m))), ...middlewares];
  }
  return middlewares.length ? { middlewares } : {};
}

/** The runtime merge of `@spinajs/http-socket`, shared so the compiler records exactly what a boot resolves. */
export function inheritSocketHandlers(entry: SocketControllerEntry, bases: readonly SocketControllerEntry[]): SocketControllerEntry {
  let commands = [...entry.commands];
  let events = [...entry.events];
  const diArgs = [...(entry.diArgs ?? [])];
  let contract = entry.contract;
  let { access, fields, policies = [] } = entry;

  for (const base of bases) {
    // A class's own @SocketAccess replaces the inherited one; other inherited class groups stay alternatives before its own.
    // Groups already present are skipped, so merging an entry that already carries its bases changes nothing.
    const present = new Set(policies.map((g) => JSON.stringify(g)));
    const inherited = (base.policies ?? []).filter((g) => (access === undefined || !isSocketAccessGroup(g)) && !present.has(JSON.stringify(g)));
    policies = [...inherited, ...policies];
    if (access === undefined) fields ??= base.fields;
    access ??= base.access;
    commands = commands.map((mine) => redeclared(mine, base));
    commands.push(...base.commands.filter((c) => !commands.some((own) => own.handler === c.handler)).map((c) => ({ ...c, inheritedFrom: c.inheritedFrom ?? base.id })));
    events = events.map((mine) => redeclaredEvent(mine, base));
    events.push(...base.events.filter((e) => !events.some((own) => own.name === e.name || sameEventHandler(own, e))).map((e) => ({ ...e, inheritedFrom: e.inheritedFrom ?? base.id })));
    diArgs.push(...(base.diArgs ?? []).filter((a) => !diArgs.some((own) => own.handler === a.handler)));
    contract ??= base.contract;
  }
  return { ...entry, ...(access ? { access } : {}), ...(fields ? { fields } : {}), ...(policies.length ? { policies } : {}), ...inheritSocketMiddlewares(entry, bases), commands, events, ...(diArgs.length ? { diArgs } : {}), ...(contract ? { contract } : {}) };
}
