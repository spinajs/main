import type { ControllerEntry, RouteEntry } from '@spinajs/manifest';
import type { OpenAPIV3_1 } from 'openapi-types';
import { isPlainObject, isStringArray } from '@spinajs/util';
import { applyCacheHeaders } from './cache-headers.js';
import type { ComponentRegistry } from './components.js';
import { IDEMPOTENCY_ANSWERS, REPLAYED_HEADER, REPLAYED_HEADER_NAME, RETRY_AFTER_HEADER } from './idempotency.js';
import { applyListHeaders } from './list-headers.js';
import { isAnonymous, permissionsOf, ruleOf } from './security.js';

export interface ResponseOptions {
  errorSchemaId: string;
  etag: boolean;
  /** Media types the app exports lists in; undefined when the caller does not know them. */
  exportTypes?: string[];
}

const STANDARD: Record<number, string> = {
  400: 'Bad request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  413: 'Payload too large',
  422: 'Validation error',
  500: 'Internal server error',
};

function problem(status: number, description: string | undefined, registry: ComponentRegistry, errorSchemaId: string): OpenAPIV3_1.ResponseObject {
  return { description: description ?? STANDARD[status] ?? String(status), content: { 'application/problem+json': { schema: { $ref: registry.ref(errorSchemaId) } } } };
}

type Schema = Record<string, unknown>;

/**
 * The response schema of a field-filtered route (`@Access(…, { fields })`): every property optional and marked with
 * the permission whose field set decides it. A component is copied inline, so routes without filtering keep it as is.
 */
export function redactable(schema: unknown, permission: string, registry: ComponentRegistry, depth = 0): unknown {
  if (!isPlainObject(schema) || depth > 8) return schema;
  if (typeof schema.$ref === 'string') {
    const component = registry.schemas()[schema.$ref.replace('#/components/schemas/', '')];
    return isPlainObject(component) ? redactable(component, permission, registry, depth + 1) : schema;
  }
  const { required: _required, ...rest } = schema;
  const out: Schema = { ...rest };
  if (isPlainObject(schema.items)) out.items = redactable(schema.items, permission, registry, depth + 1);
  if (isPlainObject(schema.properties)) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, p]) => [name, isPlainObject(p) ? { ...p, 'x-spina-fields': permission } : p]));
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) if (Array.isArray(schema[key])) out[key] = (schema[key] as unknown[]).map((m) => redactable(m, permission, registry, depth + 1));
  return out;
}

/** The permission whose field set redacts the route's response, when the route filters fields; `''` when the build could not read it. */
function fieldsPermission(route: RouteEntry, controller: ControllerEntry): string | undefined {
  const filtered = [...route.middlewares, ...controller.middlewares].some((m) => m.type === 'AuthzFieldsMiddleware');
  return filtered ? (permissionsOf(route, controller)[0] ?? '') : undefined;
}

function success(route: RouteEntry, controller: ControllerEntry, registry: ComponentRegistry): OpenAPIV3_1.ResponseObject {
  if (route.method === 'file') return { description: 'Successful response', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } };
  const id = route.returnType.schema;
  if (!id) return { description: 'Successful response' };
  const permission = fieldsPermission(route, controller);
  const schema = permission === undefined ? registry.refOrInline(id) : redactable(registry.refOrInline(id), permission, registry);
  return { description: 'Successful response', content: { 'application/json': { schema: schema as OpenAPIV3_1.SchemaObject } } };
}

function documented(route: RouteEntry, registry: ComponentRegistry, errorSchemaId: string, responses: OpenAPIV3_1.ResponsesObject): void {
  for (const doc of route.doc?.responses ?? []) {
    responses[String(doc.status)] = doc.type?.schema
      ? { description: doc.description ?? STANDARD[doc.status] ?? String(doc.status), content: { 'application/json': { schema: registry.refOrInline(doc.type.schema) as OpenAPIV3_1.SchemaObject } } }
      : problem(doc.status, doc.description, registry, errorSchemaId);
  }
}

/** The statuses the route itself answers: its controller's error map, and 401/403 when it is guarded. */
function owned(route: RouteEntry, controller: ControllerEntry, errorMap: Record<string, number>): number[] {
  const statuses = new Set(Object.values(errorMap));
  if (ruleOf(route, controller) !== undefined && !isAnonymous(route, controller)) {
    statuses.add(401);
    statuses.add(403);
  }
  return [...statuses];
}

const readsArguments = (route: RouteEntry): boolean => route.params.some((p) => p.wire && p.wire.in !== 'none');

function addProblem(responses: OpenAPIV3_1.ResponsesObject, status: number, registry: ComponentRegistry, errorSchemaId: string): void {
  if (!responses[String(status)]) responses[String(status)] = problem(status, undefined, registry, errorSchemaId);
}

/** A status the route already answers stays, as in the JSDoc builder, so Retry-After goes only on a 409 added here. */
function idempotent(route: RouteEntry, registry: ComponentRegistry, errorSchemaId: string, responses: OpenAPIV3_1.ResponsesObject): void {
  if (!route.idempotency) return;
  for (const [status, description] of Object.entries(IDEMPOTENCY_ANSWERS)) {
    if (responses[status]) continue;
    const answer = problem(Number(status), description, registry, errorSchemaId);
    responses[status] = status === '409' ? { ...answer, headers: { 'Retry-After': RETRY_AFTER_HEADER } } : answer;
  }
  for (const [status, response] of Object.entries(responses)) {
    if (!status.startsWith('2') || '$ref' in response) continue;
    response.headers = { ...response.headers, [REPLAYED_HEADER_NAME]: REPLAYED_HEADER };
  }
}

/** The types `@ExportRequest()` picks from at run time; of an app whose types are not known, those the route names. */
function exportTypesOf(route: RouteEntry, offered: string[] | undefined): string[] {
  const exported = route.params.find((p) => p.kind === 'ExportRequestArg');
  if (!exported) return [];
  const { types: named } = (exported.options ?? {}) as { types?: unknown };
  // The build records `null` for a member it cannot read.
  const types = isStringArray(named) ? named : undefined;
  return offered ? offered.filter((type) => types?.includes(type) ?? true) : (types ?? []);
}

/** An export route also answers its 200 as a file, 406 when the client takes no type on offer and 400 over the row cap. */
function exporting(route: RouteEntry, registry: ComponentRegistry, { errorSchemaId, exportTypes }: ResponseOptions, responses: OpenAPIV3_1.ResponsesObject): void {
  const types = exportTypesOf(route, exportTypes);
  if (types.length === 0) return;
  const ok = responses['200'];
  if (ok && !('$ref' in ok)) {
    ok.content ??= route.returnType.text === 'ExportResponse' ? {} : { 'application/json': {} };
    for (const type of types) ok.content[type] ??= { schema: type.startsWith('text/') ? { type: 'string' } : { type: 'string', format: 'binary' } };
  }
  // The route answers this one without a problem document.
  responses['406'] ??= { description: 'The Accept header names no type this route answers' };
  responses['400'] ??= problem(400, 'The export matches more rows than it may hold (http.export.maxRows)', registry, errorSchemaId);
}

export function buildResponses(route: RouteEntry, controller: ControllerEntry, errorMap: Record<string, number>, registry: ComponentRegistry, options: ResponseOptions): OpenAPIV3_1.ResponsesObject {
  const { errorSchemaId, etag } = options;
  const responses: OpenAPIV3_1.ResponsesObject = {};
  const text = route.returnType.text;
  if (text === 'void' || text === 'undefined') responses['204'] = { description: 'No content' };
  else responses['200'] = success(route, controller, registry);

  documented(route, registry, errorSchemaId, responses);
  for (const status of owned(route, controller, errorMap)) addProblem(responses, status, registry, errorSchemaId);
  // After the route's own statuses, before the argument 400: these two say why, the implied one only that a value failed.
  idempotent(route, registry, errorSchemaId, responses);
  exporting(route, registry, options, responses);
  if (readsArguments(route)) addProblem(responses, 400, registry, errorSchemaId);
  applyListHeaders(responses, route);
  applyCacheHeaders(responses, route, controller, etag);

  return Object.fromEntries(Object.entries(responses).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
