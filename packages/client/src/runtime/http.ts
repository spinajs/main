import { ProblemError, type ProblemDetails } from './errors.js';
import { fillPath } from './path.js';
import { bindArgs, checkHeader, type ArgWire, type RequestParts } from './wire.js';

export interface ClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Passed to fetch; in a browser, `include` sends the cookies the browser holds for the API origin. */
  credentials?: RequestCredentials;
  onProblem?: (p: ProblemDetails) => void;
  /** Runs on the JSON body of a reply; its result is the call's result, and a throw rejects the call. Of a `headerPage` route it gets the array, before the page is folded. Not called for 204, `void` routes, text replies or errors. */
  parseReply?: (route: { controller: string; name: string }, value: unknown) => unknown;
  /** Extra fetch options per call, merged after the client's own; the runtime keeps `method`, `headers` and `body`. */
  init?: (route: { controller: string; name: string; method: string }) => RequestInit;
}

export interface RouteDefinition {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head';
  /**
   * `{name}` placeholders take one segment, `{*name}` an array of segments, `[...]` is an optional group left out
   * when a placeholder inside it has no value, and `\` escapes the next character.
   */
  path: string;
  /** One entry per positional argument; absent for a route without arguments. */
  args?: ArgWire[];
  void?: boolean;
  /** The reply is an array with its paging data in headers; the call resolves to `{ items, total }` or `{ items, next }`. */
  headerPage?: { kind: 'offset' } | { kind: 'cursor'; param: string };
}

export type ClientDefinition = Record<string, Record<string, RouteDefinition>>;

type Bag = Record<string, unknown>;

function asBag(value: unknown): Bag {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Bag) : {};
}

function buildUrl(baseUrl: string, route: RouteDefinition, parts: RequestParts): string {
  const path = fillPath(route.path, parts.path, `${route.method.toUpperCase()} ${route.path}`);
  const qs = parts.query.join('&');
  return `${baseUrl.replace(/\/+$/, '')}${path}${qs ? `?${qs}` : ''}`;
}

function requestBody(parts: RequestParts, headers: Record<string, string>): BodyInit | undefined {
  if (parts.form) return parts.form;
  if (parts.body instanceof Blob) return parts.body;
  const hasFields = Object.keys(parts.fields).length > 0;
  if (parts.body === undefined && !hasFields) return undefined;
  headers['content-type'] = 'application/json';
  return JSON.stringify(hasFields ? { ...asBag(parts.body), ...parts.fields } : parts.body);
}

type Json = Record<string, unknown>;

function parseObject(text: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

const textMember = (body: Json, key: string): string | undefined => (typeof body[key] === 'string' ? body[key] : undefined);

/** Takes only the RFC 9457 members, and the `code` and `errors` extensions the server declares, from an error body. */
async function toProblem(response: Response, contentType: string): Promise<ProblemDetails> {
  const text = await response.text();
  const body = contentType.includes('json') ? parseObject(text) : undefined;
  const problem: ProblemDetails = { type: 'about:blank', title: response.statusText || 'Error', status: response.status };
  if (!body) return text ? { ...problem, detail: text } : problem;
  const status = body.status;
  if (typeof status === 'number' && Number.isInteger(status)) problem.status = status;
  for (const key of ['type', 'title'] as const) problem[key] = textMember(body, key) ?? problem[key];
  for (const key of ['detail', 'instance', 'code'] as const) {
    const value = textMember(body, key);
    if (value !== undefined) problem[key] = value;
  }
  if (body.errors !== undefined) problem.errors = body.errors;
  return problem;
}

async function requestHeaders(options: ClientOptions, parts: RequestParts): Promise<Record<string, string>> {
  const headers: Record<string, string> = { accept: 'application/json, application/problem+json' };
  for (const [name, value] of Object.entries((await options.headers?.()) ?? {})) {
    checkHeader(name, value);
    headers[name.toLowerCase()] = value;
  }
  Object.assign(headers, parts.headers);
  if (parts.cookies.length > 0) headers.cookie = [headers.cookie, ...parts.cookies].filter(Boolean).join('; ');
  return headers;
}

function requestInit(route: RouteDefinition, options: ClientOptions, headers: Record<string, string>, id: { controller: string; name: string }): RequestInit {
  const extra: RequestInit = { ...options.init?.({ ...id, method: route.method }) };
  delete extra.body;
  return { ...(options.credentials ? { credentials: options.credentials } : {}), ...extra, method: route.method.toUpperCase(), headers };
}

/** The `param` of the `rel="next"` target of a `Link` header; null on the last page. */
function nextCursor(link: string | null, param: string): string | null {
  for (const [, target, attributes] of (link ?? '').matchAll(/<([^>]*)>([^<]*)/g)) {
    const rel = /;\s*rel="?([^";,]*)/i.exec(attributes)?.[1] ?? '';
    // The target is relative, and only its query is read.
    if (rel.split(' ').includes('next')) return new URL(target, 'http://link.invalid').searchParams.get(param);
  }
  return null;
}

function foldHeaderPage({ headerPage }: RouteDefinition, headers: Headers, rows: unknown): unknown {
  if (!headerPage || !Array.isArray(rows)) return rows;
  const items: unknown[] = rows;
  if (headerPage.kind === 'cursor') return { items, next: nextCursor(headers.get('link'), headerPage.param) };
  return { items, total: Number(headers.get('x-total-count') ?? items.length) };
}

function call(route: RouteDefinition, options: ClientOptions, id: { controller: string; name: string }) {
  return async (...args: unknown[]): Promise<unknown> => {
    const doFetch = options.fetch ?? globalThis.fetch;
    const parts = bindArgs(route.args ?? [], args);

    const headers = await requestHeaders(options, parts);
    const init = requestInit(route, options, headers, id);
    const body = requestBody(parts, headers);
    if (body !== undefined) init.body = body;

    const response = await doFetch(buildUrl(options.baseUrl, route, parts), init);
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok) {
      const problem = await toProblem(response, contentType);
      options.onProblem?.(problem);
      throw new ProblemError(problem, response.status);
    }
    if (route.void || response.status === 204) return undefined;
    if (!contentType.includes('json')) return response.text();
    const value: unknown = await response.json();
    return foldHeaderPage(route, response.headers, options.parseReply ? options.parseReply(id, value) : value);
  };
}

export function createClient<T>(definition: ClientDefinition, options: ClientOptions): T {
  const client: Record<string, Record<string, unknown>> = {};
  for (const [controller, routes] of Object.entries(definition)) {
    client[controller] = {};
    for (const [name, route] of Object.entries(routes)) client[controller][name] = call(route, options, { controller, name });
  }
  return client as T;
}
