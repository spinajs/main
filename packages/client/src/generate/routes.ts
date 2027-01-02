import { controllerKey, type ControllerEntry, type ParamEntry, type ParamWire, type RouteEntry } from '@spinajs/manifest';
import type { RouteDefinition } from '../runtime/http.js';
import { clientPath, UnsupportedPathError, type ClientPath, type Placeholder } from './path.js';
import { literal, type TypeContext } from './ts-type.js';

const FILE_KINDS = new Set(['FromFile', 'FromCSV', 'FromJSONFile']);
const FILE_TYPE = 'Blob | File';
const SEGMENTS_TYPE = 'string[]';

export interface ArgumentModel {
  name: string;
  type: string;
  /** The named types `type` mentions, which a file using it must import. */
  typeNames: string[];
  required: boolean;
  wire: ParamWire;
  /** Manifest schema id of the parameter type, when the compiler recorded one. */
  schema?: string;
}

export type RouteKind = 'query' | 'mutation' | 'none';

/** `RouteEntry.pagination` of a route whose page parameter the client can send. */
export interface PaginationModel {
  kind: 'offset' | 'cursor';
  /** The argument that carries the page parameter, and the property inside it (`[]` for the argument itself). */
  param: { arg: string; path: string[] };
  /** First page index of an `offset` route: 0 or 1. */
  firstPage?: number;
}

/** The body is the rows of a page, which the runtime folds with its headers into `{ items, total }` or `{ items, next }`. */
export type HeaderPage = NonNullable<RouteDefinition['headerPage']>;

export interface RouteModel {
  controllerKey: string;
  name: string;
  method: RouteDefinition['method'];
  /** The Express 5 route path from the manifest. */
  fullPath: string;
  kind: RouteKind;
  args: ArgumentModel[];
  /** TypeScript expression of what the call resolves to. */
  returns: string;
  /** The named types `returns` mentions. */
  returnTypeNames: string[];
  /** Manifest schema id of the reply body. */
  returnSchema?: string;
  /** Set for a `@Paged()` list; `returns` is then the page, and `returnSchema` the rows. */
  headerPage?: HeaderPage;
  /** The route-table literal `client.ts` prints. */
  definition: string;
  /** Absent on a route that returns no page, and on a page without a page parameter (doctor HTTP007). */
  pagination?: PaginationModel;
}

function routeLabel(controller: ControllerEntry, route: RouteEntry): string {
  return `generateClient: ${controller.className}.${route.handler} (${route.method.toUpperCase()} ${route.fullPath})`;
}

function sentWire(label: string, param: ParamEntry): ParamWire | undefined {
  if (!param.wire) throw new Error(`${label} parameter '${param.name}' (${param.kind}) has no wire binding; rebuild the manifest with the current @spinajs/compiler`);
  return param.wire.in === 'none' ? undefined : param.wire;
}

function pathOf(label: string, route: RouteEntry): ClientPath {
  try {
    return clientPath(route.fullPath);
  } catch (e) {
    if (e instanceof UnsupportedPathError) throw new Error(`${label} uses path syntax the client does not support: ${e.message}`, { cause: e });
    throw e;
  }
}

function argumentType(param: ParamEntry, wire: ParamWire, ctx: TypeContext): string {
  if (wire.in === 'multipart' && FILE_KINDS.has(param.kind)) return wire.multiple ? `(${FILE_TYPE})[]` : FILE_TYPE;
  return ctx.typeOf(param.runtimeType);
}

// The server still needs a segment for a placeholder no argument reads, so the caller passes it.
function placeholderArguments(path: ClientPath, args: ArgumentModel[]): ArgumentModel[] {
  if (args.some((a) => a.wire.in === 'path' && a.wire.shape === 'whole')) return [];
  const bound = new Set(args.filter((a) => a.wire.in === 'path').map((a) => a.wire.name));
  const taken = new Set(args.map((a) => a.name));
  return path.placeholders
    .filter((p) => !bound.has(p.name))
    .map((p) => ({ name: taken.has(p.name) ? `${p.name}Path` : p.name, type: p.splat ? SEGMENTS_TYPE : 'string | number', typeNames: [], required: !p.optional, wire: { in: 'path', name: p.name, shape: 'value' } }));
}

function sentArgument(param: ParamEntry, wire: ParamWire, placeholders: Map<string, Placeholder>, ctx: TypeContext): ArgumentModel {
  const schema = param.runtimeType.schema !== undefined ? { schema: param.runtimeType.schema } : {};
  if (wire.in !== 'path') {
    const { type, names } = ctx.withNames(() => argumentType(param, wire, ctx));
    return { name: param.name, type, typeNames: names, required: param.required, wire, ...schema };
  }
  // The runtime cannot build the URL without a path value, whatever the controller parameter says.
  const placeholder = wire.name !== undefined ? placeholders.get(wire.name) : undefined;
  const { type, names } = placeholder?.splat ? { type: SEGMENTS_TYPE, names: [] } : ctx.withNames(() => argumentType(param, wire, ctx));
  return { name: param.name, type, typeNames: names, required: !placeholder?.optional, wire, ...schema };
}

// FromBody reads req.body, which no parser fills for a multipart request: the handler would get null.
function refuseBodyWithMultipart(label: string, args: ArgumentModel[]): void {
  const names = (location: string) => args.filter((a) => a.wire.in === location).map((a) => `'${a.name}'`);
  const [body, multipart] = [names('body'), names('multipart')];
  if (body.length > 0 && multipart.length > 0) {
    throw new Error(`${label} sends body argument(s) ${body.join(', ')} next to multipart argument(s) ${multipart.join(', ')}; the server reads no body from a multipart request, so send those values with @FormField()`);
  }
}

function routeArguments(label: string, route: RouteEntry, path: ClientPath, ctx: TypeContext): ArgumentModel[] {
  const placeholders = new Map(path.placeholders.map((p) => [p.name, p]));
  const args: ArgumentModel[] = [];
  for (const param of [...route.params].sort((a, b) => a.index - b.index)) {
    const wire = sentWire(label, param);
    if (wire) args.push(sentArgument(param, wire, placeholders, ctx));
  }
  refuseBodyWithMultipart(label, args);
  return [...args, ...placeholderArguments(path, args)];
}

export function parameterList(args: ArgumentModel[]): string[] {
  const lastRequired = args.map((a) => a.required).lastIndexOf(true);
  return args.map((a, i) => {
    if (a.required) return `${a.name}: ${a.type}`;
    return i < lastRequired ? `${a.name}: ${a.type} | undefined` : `${a.name}?: ${a.type}`;
  });
}

function wireLiteral(wire: ParamWire): string {
  const parts = [`in: ${literal(wire.in)}`, ...(wire.name !== undefined ? [`name: ${literal(wire.name)}`] : []), `shape: ${literal(wire.shape)}`, ...(wire.multiple ? ['multiple: true'] : [])];
  return `{ ${parts.join(', ')} }`;
}

const headerPageLiteral = (page: HeaderPage) => `{ kind: ${literal(page.kind)}${page.kind === 'cursor' ? `, param: ${literal(page.param)}` : ''} }`;

// A file route is a download link, not cached data, and a HEAD reply has no body to cache.
function routeKind(method: RouteEntry['method']): RouteKind {
  if (method === 'get') return 'query';
  return method === 'head' || method === 'file' ? 'none' : 'mutation';
}

// `param.arg` is the ParamEntry name, which an argument keeps; a path deeper than one property is not one the compiler records.
function paginationModel(route: RouteEntry, args: ArgumentModel[]): PaginationModel | undefined {
  const { pagination } = route;
  const param = pagination?.param;
  const arg = param && args.find((a) => a.name === param.arg && a.wire.in === 'query');
  if (!pagination || !param || !arg || param.path.length > 1 || (param.path.length === 0) !== (arg.wire.shape === 'value')) return undefined;
  const located = { kind: pagination.kind, param: { arg: param.arg, path: [...param.path] } };
  return pagination.kind === 'offset' ? { ...located, firstPage: pagination.firstPage ?? 1 } : located;
}

// `after` is where `CursorOk` puts the cursor of a route that names no other parameter.
function headerPageOf({ pagination }: RouteEntry, args: ArgumentModel[]): HeaderPage | undefined {
  if (pagination?.wire !== 'headers') return undefined;
  if (pagination.kind === 'offset') return { kind: 'offset' };
  const param = pagination.param?.path[0] ?? args.find((a) => a.name === pagination.param?.arg)?.wire.name;
  return { kind: 'cursor', param: param ?? 'after' };
}

/** The schema of the page a header-paged call resolves to, around the schema of its rows. */
export function headerPageSchema({ kind }: HeaderPage, items: unknown): Record<string, unknown> {
  const properties = kind === 'offset' ? { items, total: { type: 'integer', minimum: 0 } } : { items, next: { type: ['string', 'null'] } };
  return { type: 'object', required: Object.keys(properties), properties };
}

function returnsOf(body: string, headerPage: HeaderPage | undefined): string {
  if (!headerPage) return body;
  return `{ items: ${body}; ${headerPage.kind === 'offset' ? 'total: number' : 'next: string | null'} }`;
}

export function routeModel(controller: ControllerEntry, route: RouteEntry, ctx: TypeContext): RouteModel {
  const label = routeLabel(controller, route);
  const path = pathOf(label, route);
  const args = routeArguments(label, route, path, ctx);
  const { type, names } = ctx.withNames(() => ctx.typeOf(route.returnType));
  const redacted = type !== 'void' && [...route.middlewares, ...controller.middlewares].some((m) => m.type === 'AuthzFieldsMiddleware');
  const headerPage = headerPageOf(route, args);
  const returns = returnsOf(redacted ? ctx.redacted(type) : type, headerPage);
  // client.ts re-exports Redacted, so a companion imports it with the route's other types
  const returnTypeNames = redacted ? [...names, 'Redacted'].sort() : names;
  const method = route.method === 'file' ? 'get' : route.method;
  const parts = [`method: ${literal(method)}`, `path: ${literal(path.template)}`, `args: [${args.map((a) => wireLiteral(a.wire)).join(', ')}]`, ...(returns === 'void' ? ['void: true'] : []), ...(headerPage ? [`headerPage: ${headerPageLiteral(headerPage)}`] : [])];
  return {
    controllerKey: controllerKey(controller),
    name: route.handler,
    method,
    fullPath: route.fullPath,
    kind: routeKind(route.method),
    args,
    returns,
    returnTypeNames,
    ...(route.returnType.schema !== undefined ? { returnSchema: route.returnType.schema } : {}),
    ...(headerPage ? { headerPage } : {}),
    definition: `{ ${parts.join(', ')} }`,
    ...withPagination(paginationModel(route, args)),
  };
}

const withPagination = (pagination: PaginationModel | undefined) => (pagination ? { pagination } : {});

export function controllerBase(controller: ControllerEntry): string {
  return controller.className.replace(/Controller$/, '');
}
