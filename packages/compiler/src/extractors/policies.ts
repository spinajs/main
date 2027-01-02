import { ts } from '@spinajs/compiler-api';
import type { GlobalMiddlewareRef, MiddlewareRef, PolicyRef, RouteEntry } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { decoratorsOf, findDecorator, identifierName, initializerOf, literalValue, propertyInitializer, type DecoratorInfo } from '../decorators.js';
import { declaredDecorator, decoratorOrigin, originOf } from './decorator-origin.js';
import { fieldsOf } from './fields-read.js';
import { isPlainJson, memberOf, objectLiteralOf } from './object-literals.js';
import { publicOf } from './public.js';
import { unwrapExpression } from '../symbols.js';
import { isStringArray } from '@spinajs/util';

export const HTTP = '@spinajs/http';
export const AUTHZ_HTTP = '@spinajs/authz-http';
export const HTTP_SOCKET = '@spinajs/http-socket';

const refOf = (expr: ts.Expression | undefined, ctx: ExtractorContext): string => {
  const value = identifierName(expr) ?? literalValue(expr, ctx);
  return typeof value === 'string' ? value : 'unknown';
};

interface AccessInfo {
  access?: string[];
  allowAnonymous?: boolean;
  also: string[];
  fieldsFilter: boolean;
  /** The options whose `fields` the build cannot read, or a spread of the arguments it cannot read. */
  unreadFields: ts.Expression | undefined;
  /** The spread the build cannot read is the first argument, so no permission is known. */
  unreadPermissions?: boolean;
}

type FieldsFilter = Pick<AccessInfo, 'fieldsFilter' | 'unreadFields'>;

/** A `fields` the build cannot read counts as filtering: a redacted reply must not be documented or cached as unredacted. */
function fieldsFilterOf(options: ts.Expression, ctx: ExtractorContext): FieldsFilter {
  const fields = fieldsOf(options, { checker: ctx.checker, info: () => undefined });
  if (fields.set && fields.value === undefined) return { fieldsFilter: true, unreadFields: options };
  return { fieldsFilter: fields.set && (fields.value === 'filter' || fields.value === 'filter-rows'), unreadFields: undefined };
}

const unreadNote = (unread: ts.Expression, permissions: boolean | undefined): string =>
  !ts.isSpreadElement(unread) ? 'the fields option of @Access' : permissions ? 'the arguments of @Access' : 'an argument of @Access';

/** The `also` policies of the options of `@Access` or `@SocketAccess`, by class name. */
export function alsoOf(options: ts.Expression | undefined, ctx: ExtractorContext): string[] {
  const read = options && memberOf(options, 'also', { checker: ctx.checker, info: () => undefined });
  const policies = read?.set ? arrayLiteralOf(read.value, ctx) : undefined;
  return policies ? policies.elements.map((e) => refOf(e, ctx)) : [];
}

function accessOptions(arg: ts.Expression | undefined, ctx: ExtractorContext): FieldsFilter & { also: string[] } {
  if (!arg) return { also: [], fieldsFilter: false, unreadFields: undefined };
  // read once with notes: the members are read quietly so that nothing is noted twice
  if (ts.isObjectLiteralExpression(arg)) literalValue(arg, ctx);
  return { also: alsoOf(arg, ctx), ...fieldsFilterOf(arg, ctx) };
}

/** The permissions of `@Access` or `@SocketAccess`; none when one of them cannot be read, since a list with a gap states another rule. */
export function permissionsOf(expr: ts.Expression | undefined, ctx: ExtractorContext): string[] {
  const value = literalValue(expr, ctx);
  const permissions = Array.isArray(value) ? value : [value];
  return isStringArray(permissions) ? permissions : [];
}

/**
 * An unread spread keeps the rule with no permissions (or the literal one written before it) and counts as filtering:
 * dropping it would document a guarded route as unguarded, and a redacted reply as unredacted.
 */
function accessArgsOf(d: DecoratorInfo, ctx: ExtractorContext): Omit<AccessInfo, 'allowAnonymous'> {
  const args = spreadArgs(d, ctx);
  const unread = args.find(ts.isSpreadElement);
  if (unread && unread === args[0]) return { access: [], also: [], fieldsFilter: true, unreadFields: unread, unreadPermissions: true };
  const access = permissionsOf(args[0], ctx);
  return unread ? { access, also: [], fieldsFilter: true, unreadFields: unread } : { access, ...accessOptions(args[1], ctx) };
}

/** By package or by written name, unlike the guards: a lost `@AllowAnonymous` would show an open route as closed. */
export const allowsAnonymous = (node: ts.HasDecorators, ctx: ExtractorContext): boolean =>
  !!findDecorator(node, 'AllowAnonymous') || !!declaredDecorator(node, AUTHZ_HTTP, ['AllowAnonymous'], ctx);

function accessOf(node: ts.HasDecorators, ctx: ExtractorContext): AccessInfo {
  const access = declaredDecorator(node, AUTHZ_HTTP, ['Access'], ctx)?.decorator;
  return {
    ...(access ? accessArgsOf(access, ctx) : { also: [], fieldsFilter: false, unreadFields: undefined }),
    ...(allowsAnonymous(node, ctx) ? { allowAnonymous: true } : {}),
  };
}

/** The array literal `expr` is written as, through wrappers and constants. */
export function arrayLiteralOf(expr: ts.Expression | undefined, ctx: ExtractorContext): ts.ArrayLiteralExpression | undefined {
  if (!expr) return undefined;
  if (ts.isArrayLiteralExpression(expr)) return expr;
  const inner = unwrapExpression(expr);
  if (inner !== expr) return arrayLiteralOf(inner, ctx);
  return ts.isIdentifier(expr) ? arrayLiteralOf(initializerOf(ctx.checker.getSymbolAtLocation(expr), ctx), ctx) : undefined;
}

/** The arguments of `d`, with a spread of an array the build can find expanded; one it cannot find stays. */
export const spreadArgs = (d: DecoratorInfo, ctx: ExtractorContext): ts.Expression[] =>
  d.args.flatMap((a): readonly ts.Expression[] => (ts.isSpreadElement(a) ? (arrayLiteralOf(a.expression, ctx)?.elements ?? [a]) : [a]));

/** The members of `@SocketPolicyGroup([{ Type, Options }, ...])` of `@spinajs/http-socket`, each with its own options. */
function socketPolicyGroup(d: DecoratorInfo, ctx: ExtractorContext): PolicyRef[] {
  const origin = decoratorOrigin(d, ctx);
  if (origin?.name !== 'SocketPolicyGroup' || origin.package !== HTTP_SOCKET || !d.args[0]) return [];
  const group = arrayLiteralOf(d.args[0], ctx);
  // Without the group the handler looks unguarded to AUTHZ003, though the server runs the group.
  if (!group) ctx.info('CMP001', `the group of @SocketPolicyGroup cannot be read (${d.args[0].getText()}): AUTHZ003 may report this handler`, d.args[0]);
  return (group?.elements ?? []).flatMap((element): PolicyRef[] => {
    const member = objectLiteralOf(element, ctx);
    if (!member) return [];
    const type = propertyInitializer(member, 'Type');
    if (!type) return [];
    const options = propertyInitializer(member, 'Options');
    const values = options ? literalValue(options, ctx) : [];
    return [{ type: refOf(type, ctx), options: Array.isArray(values) ? (values as unknown[]) : [] }];
  });
}

/** Decorators that mount a route policy through `Policy(Type, ...)`, by their declared name; matched as `FACTORY_MIDDLEWARES` are. */
const FACTORY_POLICIES: Readonly<Record<string, { package: string; type: string }>> = {
  TelemetryAccess: { package: '@spinajs/telemetry', type: 'TelemetryAccessPolicy' },
};

function factoryPolicy(d: DecoratorInfo, ctx: ExtractorContext): PolicyRef[] {
  const origin = decoratorOrigin(d, ctx);
  const factory = origin && Object.hasOwn(FACTORY_POLICIES, origin.name) ? FACTORY_POLICIES[origin.name] : undefined;
  return factory && factory.package === origin?.package ? [{ type: factory.type, options: d.args.map((a) => literalValue(a, ctx)) }] : [];
}

/** The groups of the policy decorator that `node`'s transport mounts: each transport reads only its own descriptor, which only its own decorator writes. */
export function policyGroupsOf(node: ts.HasDecorators, ctx: ExtractorContext, transport: 'http' | 'socket'): PolicyRef[][] {
  const policyDecorator = transport === 'http' ? { package: HTTP, name: 'Policy' } : { package: HTTP_SOCKET, name: 'SocketPolicy' };
  const groups: PolicyRef[][] = [];
  for (const d of decoratorsOf(node)) {
    // The runtime ignores an empty group.
    const grouped = transport === 'socket' ? socketPolicyGroup(d, ctx) : factoryPolicy(d, ctx);
    if (grouped.length) groups.push(grouped);
    const origin = decoratorOrigin(d, ctx);
    if (origin?.name !== policyDecorator.name || origin.package !== policyDecorator.package) continue;
    const first = d.args[0];
    const members = first && ts.isArrayLiteralExpression(first) ? [...first.elements] : first ? [first] : [];
    const options = d.args.slice(1).map((a) => literalValue(a, ctx));
    if (members.length) groups.push(members.map((m) => ({ type: refOf(m, ctx), options })));
  }
  return groups;
}

export interface FactoryMiddleware {
  package: string;
  type: string;
  /** Indexes of the decorator arguments recorded as `decoratorArgs`; all of them when absent. */
  args?: number[];
}

/**
 * Decorators that mount a route middleware through `Middleware(Type, ...)`, by their declared name. A decorator counts only
 * when it resolves to the package listed, so an app's own `@Deprecated` is not taken for the framework one. The recorded
 * `decoratorArgs` are the decorator's own arguments, not the constructor options it derives from them.
 */
export const FACTORY_MIDDLEWARES: Readonly<Record<string, FactoryMiddleware>> = {
  Accepts: { package: '@spinajs/http', type: 'AcceptsMiddleware' },
  BotCheck: { package: '@spinajs/http', type: 'BotCheckMiddleware' },
  Idempotent: { package: '@spinajs/http', type: 'IdempotencyMiddleware' },
  Deprecated: { package: '@spinajs/http', type: 'DeprecationMiddleware' },
  Consumes: { package: '@spinajs/http', type: 'ConsumesMiddleware' },
  NoCompression: { package: '@spinajs/http', type: 'NoCompressionMiddleware' },
  RateLimit: { package: '@spinajs/http', type: 'RateLimitMiddleware' },
  Deadline: { package: '@spinajs/http', type: 'DeadlineMiddleware' },
  Paged: { package: '@spinajs/http', type: 'PagedMiddleware' },
  SlowThreshold: { package: '@spinajs/http', type: 'SlowThresholdMiddleware' },
  Unscoped: { package: '@spinajs/authz-http', type: 'UnscopedMiddleware' },
  // `answer` (index 1) is a function, never a literal: skipping it keeps the flow and mode and spares a CMP001 note
  IpThrottle: { package: '@spinajs/authn-http', type: 'AuthnIpThrottleMiddleware', args: [0, 2] },
  TenantRoute: { package: '@spinajs/tenancy-http', type: 'TenantMiddleware' },
  NoTenant: { package: '@spinajs/tenancy-http', type: 'TenantMiddleware' },
  AllTenants: { package: '@spinajs/tenancy-http', type: 'TenantMiddleware' },
  ResponseCache: { package: '@spinajs/cache-http', type: 'ResponseCacheMiddleware' },
};

/** The decorator names that mount a middleware, as declared; an import alias of one is not listed. */
export const MIDDLEWARE_DECORATORS: readonly string[] = ['Middleware', ...Object.keys(FACTORY_MIDDLEWARES)];

/** The literal values of `args`, or nothing when one of them is not plain JSON in the source. */
export function literalArgs(args: readonly ts.Expression[], ctx: ExtractorContext): unknown[] | undefined {
  const values = args.map((a) => literalValue(a, ctx));
  return values.every(isPlainJson) ? values : undefined;
}

function factoryMiddleware(d: DecoratorInfo, ctx: ExtractorContext): MiddlewareRef | undefined {
  const origin = decoratorOrigin(d, ctx);
  const factory = origin && Object.hasOwn(FACTORY_MIDDLEWARES, origin.name) ? FACTORY_MIDDLEWARES[origin.name] : undefined;
  if (!factory || factory.package !== origin?.package) return undefined;
  const decoratorArgs = literalArgs(factory.args ? factory.args.filter((i) => i < d.args.length).map((i) => d.args[i]) : d.args, ctx);
  return decoratorArgs ? { type: factory.type, decoratorArgs } : { type: factory.type };
}

const DEFAULT_EXPORT: string = ts.InternalSymbolName.Default;

/** The declared name of the mounted class, as the factory decorators record it, so a name match also sees an import alias. */
function mountedTypeOf(expr: ts.Expression | undefined, ctx: ExtractorContext): string {
  const declared = originOf(expr, ctx)?.name;
  return declared && declared !== DEFAULT_EXPORT ? declared : refOf(expr, ctx);
}

interface DecoratedMiddleware {
  ref: MiddlewareRef;
  /** `@Idempotent` replaces a gate already mounted; `@Middleware(IdempotencyMiddleware, ...)` adds one. */
  replacesGate: boolean;
}

/**
 * Replays the decorators bottom-up, as the runtime applies them: `@Idempotent` replaces the first gate already mounted,
 * in place (http decorators.ts). So stacked ones leave one gate: the top one's arguments, where the bottom one mounted it.
 */
function asMounted(decorated: DecoratedMiddleware[]): MiddlewareRef[] {
  const gate = FACTORY_MIDDLEWARES.Idempotent.type;
  const mounted: MiddlewareRef[] = [];
  for (const { ref, replacesGate } of [...decorated].reverse()) {
    const at = replacesGate ? mounted.findIndex((m) => m.type === gate) : -1;
    if (at >= 0) mounted.splice(at, 1, ref);
    else mounted.push(ref);
  }
  return mounted.reverse();
}

/** In source order; see `MiddlewareRef`. */
function middlewaresOf(node: ts.HasDecorators, access: AccessInfo, ctx: ExtractorContext): MiddlewareRef[] {
  const decorated = decoratorsOf(node).flatMap((d): DecoratedMiddleware[] => {
    if (d.name === 'Middleware') {
      const type = mountedTypeOf(d.args[0], ctx);
      const options = literalArgs(d.args.slice(1), ctx);
      return [{ ref: options ? { type, options } : { type }, replacesGate: false }];
    }
    const factory = factoryMiddleware(d, ctx);
    return factory ? [{ ref: factory, replacesGate: factory.type === FACTORY_MIDDLEWARES.Idempotent.type }] : [];
  });
  const out = asMounted(decorated);
  const { fieldsFilter, unreadFields, unreadPermissions } = access;
  if (unreadFields) ctx.info('CMP001', `${unreadNote(unreadFields, unreadPermissions)} cannot be read (${unreadFields.getText()}): recorded ${unreadPermissions ? 'with unread permissions and ' : ''}as filtering, AUTHZ008 does not check this route`, unreadFields);
  if (fieldsFilter) out.push({ type: 'AuthzFieldsMiddleware', options: [] });
  return out;
}

type HttpGuards = Pick<RouteEntry, 'policies' | 'middlewares' | 'access' | 'allowAnonymous' | 'public'>;

function readHttpGuards(node: ts.HasDecorators, scope: 'route' | 'class', ctx: ExtractorContext): HttpGuards {
  const info = accessOf(node, ctx);
  const { access, allowAnonymous, also } = info;
  const policies = policyGroupsOf(node, ctx, 'http');
  if (access) policies.push([{ type: 'AccessPolicy', options: [scope] }, ...also.map((type) => ({ type, options: [] as unknown[] }))]);
  const middlewares = middlewaresOf(node, info, ctx);
  const reason = publicOf(node, ctx);
  return { policies, middlewares, ...(access ? { access } : {}), ...(allowAnonymous ? { allowAnonymous } : {}), ...(reason ? { public: reason } : {}) };
}

const guardsByNode = (): Map<ts.Node, HttpGuards> => new Map();

/** What the http decorators of `node` mount. Read once: a redeclared route is asked for twice, and each read notes what it cannot read. */
export function httpGuardsOf(node: ts.HasDecorators, scope: 'route' | 'class', ctx: ExtractorContext): HttpGuards {
  const known = ctx.once(guardsByNode);
  let guards = known.get(node);
  if (!guards) known.set(node, (guards = readHttpGuards(node, scope, ctx)));
  return guards;
}

/**
 * `http.routes.middlewares` as the runtime reads it: a name, a class, or `{ service, options }`, recorded by type name, and
 * as `withOptions` when it passes options. Their values are config values, which may hold secrets or objects that do not
 * serialize, and are never recorded. An entry the runtime refuses is left out; `spinajs doctor` (CFG004) reports a name
 * nothing registers.
 */
export function globalRouteMiddlewaresOf(entries: unknown): GlobalMiddlewareRef[] {
  if (!Array.isArray(entries)) return [];
  const ref = (service: unknown): GlobalMiddlewareRef | undefined => {
    if (typeof service === 'string') return { type: service };
    return typeof service === 'function' && service.name ? { type: service.name, fromClass: true } : undefined;
  };
  return entries.flatMap((entry: unknown): GlobalMiddlewareRef[] => {
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      const { service, options } = entry as { service?: unknown; options?: unknown };
      const found = ref(service);
      if (!found || (options !== undefined && !Array.isArray(options))) return [];
      return [Array.isArray(options) && options.length > 0 ? { ...found, withOptions: true } : found];
    }
    const found = ref(entry);
    return found ? [found] : [];
  });
}
