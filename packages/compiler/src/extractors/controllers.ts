import { isAbstractClass } from './abstract.js';
import ts from 'typescript';
import { configuredMountPath, controllerMountPath, DECORATED_PARAM_KIND, idempotencyOf, routeFullPath, servedPath } from '@spinajs/manifest';
import type { ControllerEntry, ParamEntry, RouteEntry, RouteOverride, RoutePagination, TypeRef } from '@spinajs/manifest';
import type { Extractor, ExtractorContext } from '../context.js';
import { globalRef } from '../runtime-ref.js';
import { decoratorsOf, findDecorator, isArrayOfType, literalValue, type DecoratorInfo } from '../decorators.js';
import { declaredDecorator } from './decorator-origin.js';
import { accessOf, MIDDLEWARE_DECORATORS, middlewaresOf, policyGroupsOf } from './policies.js';
import { routeDocOf } from './jsdoc.js';
import { isDeprecated, publicOf } from './public.js';
import { conditionOf } from './conditions.js';
import { wireOf, type RouteWireContext } from './wire.js';
import { paginationOf, type PagedRoute } from './pagination.js';

/** Parameter decorator -> the `ParameterType` (http) or route-arg type (orm-http) it registers; `ParamEntry.kind` records it. */
export const PARAM_KINDS: Record<string, string> = {
  FromDI: 'FromDi', BodyField: 'BodyFieldRouteArgs', AcceptType: 'RequestTypeRouteArgs', HeadersField: 'HeadersFieldRouteArgs',
  QueryField: 'QueryFieldRouteArgs', ParamField: 'ParamFieldRouteArgs', Query: 'FromQuery', Body: 'FromBody', Param: 'FromParams',
  Header: 'FromHeader', File: 'FromFile', Files: 'FromFile', CsvFile: 'FromCSV', JsonFile: 'FromJSONFile', Form: 'FromForm',
  FormField: 'FromFormField', Ip: 'IpRouteArgs', RequestId: 'RequestIdRouteArgs', UserAgent: 'UserAgentRouteArgs', Referer: 'RefererRouteArgs',
  RawBody: 'RawBodyRouteArgs', FromXml: 'FromXmlRouteArgs', PKey: 'FromParams', Uuid: 'FromParams', Req: 'ArgAsRequest', Res: 'ArgAsResponse', Model: 'FromModel',
  FromModel: 'FromDbModel', AsModel: 'AsDbModel', Cookie: 'FromCookie', RequestStream: 'RequestStreamArg', ContentDigest: 'ContentDigestArg',
};
export const ROUTE_METHODS: Record<string, RouteEntry['method']> = { Get: 'get', Post: 'post', Put: 'put', Patch: 'patch', Del: 'delete', Head: 'head' };
const SCHEMA_ARG_INDEX: Record<string, number> = { Query: 0, Param: 0, Header: 1, FormField: 0 };
const BUILTIN_SCHEMAS: Record<string, unknown> = {
  PKey: { type: 'number', minimum: 0 },
  Uuid: { type: 'string', minLength: 36, maxLength: 36, pattern: '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$' },
  Cookie: { type: 'string' },
};
// Values the framework injects (or binary uploads, the raw body, the parsed digest): their types are not wire input, so nothing is derived from them.
export const UNDERIVED_KINDS = new Set(['FromFile', 'ArgAsRequest', 'ArgAsResponse', 'FromDi', 'RequestStreamArg', 'ContentDigestArg']);
// The argument always has a value, so its TypeScript type says nothing about what the client must send; only `required` does.
const REQUIRED_BY_OPTION_ONLY = new Set(['ContentDigestArg']);

const HTTP = '@spinajs/http';
// Decorators whose first argument is neither the schema nor the options but still shapes the wire (header key, key location).
const WIRE_FIRST_ARG = new Set(['Header', 'PKey', 'Uuid']);
// `@PKey(type?)` / `@Uuid(type?)` register under the ParameterType given as their first argument.
const TYPED_BY_FIRST_ARG = new Set(['PKey', 'Uuid']);
const OPTIONS_ARG_INDEX: Record<string, number> = { Query: 1, Param: 1, Header: 2, FormField: 1, Body: 0, File: 0, Files: 0, Form: 0, JsonFile: 0, CsvFile: 0, FromXml: 0, Model: 0, FromModel: 0, AsModel: 0, RequestStream: 0, ContentDigest: 0 };

type NamedClass = ts.ClassDeclaration & { name: ts.Identifier };

function isRequired(p: ts.ParameterDeclaration, type: ts.Type): boolean {
  if (p.questionToken || p.initializer) return false;
  const members = type.isUnion() ? type.types : [type];
  return !members.some((t) => t.flags & ts.TypeFlags.Undefined);
}

const paramDecoratorOf = (p: ts.ParameterDeclaration): DecoratorInfo | undefined => decoratorsOf(p).find((d) => PARAM_KINDS[d.name]);

/** The `ParameterType` the runtime registers the argument under, which route-args such as `FromBody` count. */
function parameterTypeOf(dec: DecoratorInfo, ctx: ExtractorContext): string {
  const given = TYPED_BY_FIRST_ARG.has(dec.name) ? literalValue(dec.args[0], ctx) : undefined;
  return typeof given === 'string' && given !== '' ? given : PARAM_KINDS[dec.name];
}

/** The decorator argument that shapes the wire besides the type: the options object, the header key or the key location. */
function firstArgOf(dec: DecoratorInfo, options: unknown, ctx: ExtractorContext): unknown {
  if (OPTIONS_ARG_INDEX[dec.name] === 0) return options;
  return WIRE_FIRST_ARG.has(dec.name) ? literalValue(dec.args[0], ctx) : undefined;
}

const paramName = (p: ts.ParameterDeclaration): string => (ts.isIdentifier(p.name) ? p.name.text : p.name.getText());

// Route-args that never read `RuntimeType`: an annotation such as `Readable` or `IncomingMessage` is no reason to fail a boot.
const TYPE_UNREAD_DECORATORS = new Set(['Req', 'Res', 'Ip', 'RequestId', 'UserAgent', 'Referer', 'RawBody', 'AcceptType', 'RequestStream', 'ContentDigest']);

/**
 * The type `@Type(X)` of `@spinajs/http` puts in place of `design:type`: the instances of a class, or the primitive of
 * `Number`, `String`, `Boolean` and `BigInt`. `Array.ofType(X)` is not rebuilt: the argument's own type says as much.
 */
function typeOverrideOf(p: ts.ParameterDeclaration, ctx: ExtractorContext): ts.Type | undefined {
  const arg = declaredDecorator(p, HTTP, ['Type'], ctx)?.decorator.args[0];
  if (!arg || isArrayOfType(arg)) return undefined;
  const constructorType = ctx.checker.getTypeAtLocation(arg);
  const called = constructorType.getCallSignatures()[0]?.getReturnType();
  const instance = constructorType.getConstructSignatures()[0]?.getReturnType();
  // `BigInt` is called, never constructed: `BigIntConstructor` has no construct signature.
  if (!instance) return called && called.flags & ts.TypeFlags.BigInt ? called : undefined;
  return called && ctx.checker.getApparentType(called) === instance ? called : instance;
}

/** `overridden`: `@Type` set the runtime type, so the runtime never asks the manifest for it. */
function runtimeTypeOf(p: ts.ParameterDeclaration, type: ts.Type, overridden: boolean, ctx: ExtractorContext): Pick<TypeRef, 'ref' | 'refProblem'> {
  const fields = ctx.runtimeTypeFields(type, p);
  const unread = overridden || decoratorsOf(p).some((d) => TYPE_UNREAD_DECORATORS.has(d.name));
  return fields.refProblem && unread ? { ref: globalRef('Object') } : fields;
}

/** Under a decorator outside `PARAM_KINDS`: built on `Route(Parameter(...))`, so the runtime still needs its type. */
function decoratedParamOf(p: ts.ParameterDeclaration, index: number, ctx: ExtractorContext): ParamEntry | undefined {
  if (decoratorsOf(p).length === 0) return undefined;
  const declared = ctx.checker.getTypeAtLocation(p);
  const type = typeOverrideOf(p, ctx) ?? declared;
  const runtimeType = { ...ctx.plainTypeRef(ctx.checker.getNonNullableType(type)), ...runtimeTypeOf(p, type, type !== declared, ctx) };
  return { index, name: paramName(p), kind: DECORATED_PARAM_KIND, runtimeType, required: isRequired(p, declared), wire: { in: 'none', shape: 'whole' } };
}

function paramOf(p: ts.ParameterDeclaration, index: number, owner: string, route: RouteWireContext, ctx: ExtractorContext): ParamEntry | undefined {
  const dec = paramDecoratorOf(p);
  if (!dec) return decoratedParamOf(p, index, ctx);
  const name = paramName(p);
  const optionsIdx = OPTIONS_ARG_INDEX[dec.name];
  const options = literalValue(optionsIdx !== undefined ? dec.args[optionsIdx] : undefined, ctx) as { required?: boolean } | undefined;
  const schemaIdx = SCHEMA_ARG_INDEX[dec.name];
  const schema = BUILTIN_SCHEMAS[dec.name] ?? literalValue(schemaIdx !== undefined ? dec.args[schemaIdx] : undefined, ctx);
  let schemaId: string | undefined;
  if (schema !== undefined && schema !== null) {
    schemaId = `spinajs/${ctx.packageName}/${owner}.${name}`;
    ctx.schemas[schemaId] = schema;
  }
  const declared = ctx.checker.getTypeAtLocation(p);
  const type = typeOverrideOf(p, ctx) ?? declared;
  const kind = parameterTypeOf(dec, ctx);
  const nonNull = ctx.checker.getNonNullableType(type);
  const runtimeType = UNDERIVED_KINDS.has(kind) ? ctx.plainTypeRef(nonNull) : ctx.typeRef(nonNull, p, `${owner.replace('.', '_')}_${name}`);
  return {
    index, name, kind, runtimeType: { ...runtimeType, ...runtimeTypeOf(p, type, type !== declared, ctx) },
    required: options?.required === true || (!REQUIRED_BY_OPTION_ONLY.has(kind) && isRequired(p, declared)),
    ...(options !== undefined ? { options } : {}), ...(schemaId ? { schema: schemaId } : {}),
    wire: wireOf({ dec, firstArg: firstArgOf(dec, options, ctx), p, name, type, route, ctx }),
  };
}

function paramsOf(m: ts.MethodDeclaration, fullPath: string, owner: string, ctx: ExtractorContext): ParamEntry[] {
  const types = m.parameters.map((p) => paramDecoratorOf(p)).map((d) => (d ? parameterTypeOf(d, ctx) : undefined));
  const countOf = (type: string): number => types.filter((t) => t === type).length;
  const placeholders = new Set([...fullPath.matchAll(/:([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
  const wire: RouteWireContext = { bodyParams: countOf('FromBody'), asModelParams: countOf('AsDbModel'), placeholders };
  return m.parameters.map((p, i) => paramOf(p, i, owner, wire, ctx)).filter((p): p is ParamEntry => !!p);
}

function declaredPaginationOf(m: ts.MethodDeclaration, sig: ts.Signature, params: ParamEntry[], route: PagedRoute, ctx: ExtractorContext): RoutePagination | undefined {
  const typed = params.map((entry) => ({ entry, type: ctx.checker.getNonNullableType(ctx.checker.getTypeAtLocation(m.parameters[entry.index])) }));
  return paginationOf(ctx.checker.getReturnTypeOfSignature(sig), typed, m, route, ctx);
}

// `@Deprecated()` of @spinajs/http answers with the Deprecation header; the route's documentation says so too
function routeDocWithDeprecation(m: ts.MethodDeclaration, ctx: ExtractorContext, classDeprecated = false): RouteEntry['doc'] | undefined {
  const doc = routeDocOf(m, ctx);
  return classDeprecated || isDeprecated(m, ctx) ? { ...doc, deprecated: true } : doc;
}

function routeOf(m: ts.MethodDeclaration, mountPath: string, className: string, ctx: ExtractorContext, classDeprecated = false): RouteEntry | undefined {
  const dec = decoratorsOf(m).find((d) => ROUTE_METHODS[d.name]);
  if (!dec || !ts.isIdentifier(m.name)) return undefined;
  const handler = m.name.text;
  const path = (literalValue(dec.args[0], ctx) as string | undefined) ?? '';
  const sig = ctx.checker.getSignatureFromDeclaration(m);
  const returnType = sig ? ctx.typeRef(ctx.checker.getReturnTypeOfSignature(sig), m, `${className}_${handler}_Response`) : { text: 'unknown' };
  const { access, allowAnonymous } = accessOf(m, ctx);
  const doc = routeDocWithDeprecation(m, ctx, classDeprecated);
  const reason = publicOf(m, ctx);
  const middlewares = middlewaresOf(m, ctx);
  const idempotency = idempotencyOf(middlewares);
  const fullPath = servedPath(routeFullPath(mountPath, path, handler));
  const params = paramsOf(m, fullPath, `${className}.${handler}`, ctx);
  const abstract = ts.isClassDeclaration(m.parent) && isAbstractClass(m.parent);
  const pagination = sig && declaredPaginationOf(m, sig, params, { owner: className, handler, abstract }, ctx);
  return {
    method: ROUTE_METHODS[dec.name], path, handler, fullPath, params,
    returnType, ...(pagination ? { pagination } : {}), policies: policyGroupsOf(m, ctx, 'route', 'http'), middlewares,
    ...(access ? { access } : {}), ...(allowAnonymous ? { allowAnonymous } : {}), ...(reason ? { public: reason } : {}), ...(idempotency ? { idempotency } : {}), ...(doc ? { doc } : {}),
    source: ctx.sourceRef(m),
  };
}

function controllerOf(node: NamedClass, ctx: ExtractorContext): ControllerEntry {
  const bp = findDecorator(node, 'BasePath');
  const bpValue = literalValue(bp?.args[0], ctx) as string | { config: string; default: string } | undefined;
  const basePath = typeof bpValue === 'string' ? bpValue : bpValue?.default ?? null;
  const basePathConfig = typeof bpValue === 'object' && bpValue ? bpValue.config : undefined;
  const mountPath = basePathConfig && basePath ? configuredMountPath(basePath) : controllerMountPath(basePath, node.name.text);
  const { access, allowAnonymous } = accessOf(node, ctx);
  const condition = conditionOf(node, ctx);
  const reason = publicOf(node, ctx);
  const deprecated = isDeprecated(node, ctx);
  return {
    id: `${ctx.packageName}:${node.name.text}`, className: node.name.text, basePath, ...(basePathConfig ? { basePathConfig } : {}), mountPath,
    policies: policyGroupsOf(node, ctx, 'class', 'http'), middlewares: middlewaresOf(node, ctx),
    ...(access ? { access } : {}), ...(allowAnonymous ? { allowAnonymous } : {}), ...(reason ? { public: reason } : {}),
    routes: node.members.filter(ts.isMethodDeclaration).map((m) => routeOf(m, mountPath, node.name.text, ctx, deprecated)).filter((r): r is RouteEntry => !!r),
    ...(condition ? { condition } : {}), source: ctx.sourceRef(node),
  };
}

const declarations = new WeakMap<ControllerEntry, NamedClass>();

/** The class an entry of this run was extracted from; entries read from a fragment have none. */
export const declarationOf = (entry: ControllerEntry): NamedClass | undefined => declarations.get(entry);

const isDecorated = (m: ts.MethodDeclaration): boolean => decoratorsOf(m).length > 0 || m.parameters.some((p) => decoratorsOf(p).length > 0);

/** The decorators a subclass puts on methods it redeclares from `ancestor`; an undecorated redeclaration changes only the handler. */
export function routeOverridesOf(node: NamedClass, ancestor: ControllerEntry, mountPath: string, ctx: ExtractorContext): RouteOverride[] {
  const inherited = new Map(ancestor.routes.map((r) => [r.handler, r]));
  return node.members.filter(ts.isMethodDeclaration).flatMap((m) => {
    const base = ts.isIdentifier(m.name) ? inherited.get(m.name.text) : undefined;
    if (!base || !isDecorated(m)) return [];
    const route = routeOf(m, mountPath, node.name.text, ctx);
    const fullPath = route?.fullPath ?? servedPath(routeFullPath(mountPath, base.path, base.handler));
    const { access, allowAnonymous } = accessOf(m, ctx);
    const reason = publicOf(m, ctx);
    const doc = routeDocWithDeprecation(m, ctx);
    return [{
      handler: base.handler,
      ...(route ? { route } : {}),
      params: route?.params ?? paramsOf(m, fullPath, `${node.name.text}.${base.handler}`, ctx),
      policies: policyGroupsOf(m, ctx, 'route', 'http'), middlewares: middlewaresOf(m, ctx),
      ...(access ? { access } : {}), ...(allowAnonymous ? { allowAnonymous } : {}), ...(reason ? { public: reason } : {}), ...(doc ? { doc } : {}),
      source: ctx.sourceRef(m),
    }];
  });
}

const hasRoute = (node: ts.ClassDeclaration): boolean => node.members.some((m) => ts.isMethodDeclaration(m) && decoratorsOf(m).some((d) => ROUTE_METHODS[d.name]));

function controllersIn(file: ts.SourceFile, ctx: ExtractorContext, wanted: (node: ts.ClassDeclaration) => boolean): ControllerEntry[] {
  const out: ControllerEntry[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name && wanted(node)) {
      const entry = controllerOf(node as NamedClass, ctx);
      declarations.set(entry, node as NamedClass);
      out.push(entry);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

export const extractControllers: Extractor<ControllerEntry> = (ctx, file) => controllersIn(file, ctx, (node) => !isAbstractClass(node) && (hasRoute(node) || ctx.isSubclassOf(node, 'BaseController', '@spinajs/http')));

const CLASS_GUARDS = ['BasePath', 'Policy', 'Access', 'AllowAnonymous', 'Public', ...MIDDLEWARE_DECORATORS];
const hasClassGuard = (node: ts.ClassDeclaration): boolean => decoratorsOf(node).some((d) => CLASS_GUARDS.includes(d.name));

/** Abstract controllers are never mounted, but a subclass serves their routes and inherits their path and guards. */
export const extractControllerBases: Extractor<ControllerEntry> = (ctx, file) =>
  controllersIn(file, ctx, (node) => isAbstractClass(node) && (hasRoute(node) || (hasClassGuard(node) && ctx.isSubclassOf(node, 'BaseController', '@spinajs/http'))));
