import { ts } from '@spinajs/compiler-api';
import { DECORATED_PARAM_KIND, inheritController, type ControllerEntry, type RouteEntry, type SocketControllerEntry, type TypeRef } from '@spinajs/manifest';
import type { ExtractorContext, NamedClass } from '../context.js';
import { declarationOf, routeOverridesOf, UNDERIVED_KINDS } from './controllers.js';
import { methodTypeOf, withInherited, type Ancestor } from './lineage.js';
import { paginationOf } from './pagination.js';

export interface ExternalBases {
  controller(decl: ts.ClassDeclaration): ControllerEntry | undefined;
  socketController(decl: ts.ClassDeclaration): SocketControllerEntry | undefined;
}

export const NO_EXTERNAL_BASES: ExternalBases = { controller: () => undefined, socketController: () => undefined };

const TYPE_KEPT_KINDS = new Set([...UNDERIVED_KINDS, DECORATED_PARAM_KIND]);

/** `ref` with the contract types (`text`, `schema`) of `fields`; the runtime half of `ref` is kept. */
export const contractOf = (fields: TypeRef, ref: TypeRef): TypeRef => {
  const { schema: _replaced, ...rest } = ref;
  return { ...rest, text: fields.text, ...(fields.schema ? { schema: fields.schema } : {}) };
};

/**
 * `route` as `sub` sees it. Only the contract types change (`text`, `schema`): `ref`, `kind` and `wire` stay what the
 * declaring class recorded, because decorator metadata and the route-arg conversion are bound where the decorator ran.
 * `pagination` is re-derived with them, so a generic base returning `Page<T>` records the item the subclass binds.
 */
function asSeenBy(route: RouteEntry, sub: NamedClass, declaring: ts.ClassDeclaration, ctx: ExtractorContext): RouteEntry {
  const seen = methodTypeOf(sub, route.handler, ctx.checker);
  if (!seen || seen === methodTypeOf(declaring, route.handler, ctx.checker)) return route;
  const [signature] = seen.getCallSignatures();
  if (!signature) return route;

  const hint = `${sub.name.text}_${route.handler}`;
  const typeOf = (index: number): ts.Type | undefined => {
    const param = signature.parameters[index];
    return param && ctx.checker.getNonNullableType(ctx.checker.getTypeOfSymbolAtLocation(param, sub));
  };
  const params = route.params.map((p) => {
    const type = typeOf(p.index);
    if (!type || TYPE_KEPT_KINDS.has(p.kind)) return p;
    return { ...p, runtimeType: contractOf(ctx.typeRef(type, sub, `${hint}_${p.name}`), p.runtimeType) };
  });
  const returnType = ctx.checker.getReturnTypeOfSignature(signature);
  const typed = params.flatMap((entry) => {
    const type = typeOf(entry.index);
    return type ? [{ entry, type }] : [];
  });
  const response = ctx.typeRef(returnType, sub, `${hint}_Response`);
  const pagination = paginationOf(returnType, typed, sub, { owner: sub.name.text, handler: route.handler, middlewares: route.middlewares }, ctx);
  const { pagination: _declared, ...rest } = route;
  return { ...rest, params, returnType: response, ...(pagination ? { pagination } : {}) };
}

/** Every entry with what its ancestors contribute, in input order. Entries are resolved ancestors first, each once. */
export function withInheritedRoutes(entries: ControllerEntry[], ctx: ExtractorContext, external: ExternalBases): ControllerEntry[] {
  return withInherited(entries, ctx.checker, declarationOf, (decl) => external.controller(decl), (own, node, ancestor) => inheritFrom(own, node, ancestor, ctx));
}

function inheritFrom(own: ControllerEntry, node: NamedClass, ancestor: Ancestor<ControllerEntry>, ctx: ExtractorContext): ControllerEntry {
  const seen = { ...ancestor.entry, routes: ancestor.entry.routes.map((r) => asSeenBy(r, node, ancestor.declaration, ctx)) };
  const mountPath = own.basePath !== null ? (own.mountPath ?? own.basePath) : seen.basePath !== null ? (seen.mountPath ?? seen.basePath) : own.className.toLowerCase();
  return inheritController(seen, own, routeOverridesOf(node, seen, mountPath, ctx));
}
