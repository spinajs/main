import { companionHeader, manifestHashCheck } from './companion.js';
import type { ClientModel } from './model.js';
import type { GeneratorDiagnostic } from './zod/diagnostics.js';
import { clientPath } from './path.js';
import type { RouteModel } from './routes.js';
import { literal, propertyKey } from './ts-type.js';

export interface MswEmitResult {
  contents: string;
  diagnostics: GeneratorDiagnostic[];
}

// MSW reads `:name` as \w+ and has no `{...}` groups or named wildcards: `*` is its only wildcard, reported as params['0'], params['1'], ...
const MSW_NAME = /^[A-Za-z_]\w*$/;

// MSW matches the path of a request without its query or fragment, so a literal `?` or `#` can only be one the client percent-encodes.
const MSW_LITERAL: Record<string, string> = { ':': '\\:', '*': '\\*', '\\': '\\\\', '?': '%3F', '#': '%23' };

export class MswPathError extends Error {}

interface Parsed {
  variants: string[];
  next: number;
}

/** Reads a client path template (`{name}`, `{*name}`, `[...]`, `\` escapes) into every path MSW needs to match it. */
function variantsOf(template: string, start: number, nested: boolean): Parsed {
  let variants = [''];
  let i = start;
  const append = (text: string) => {
    variants = variants.map((v) => v + text);
  };
  while (i < template.length) {
    const char = template[i];
    if (char === ']') {
      if (nested) return { variants, next: i + 1 };
      throw new Error(`unbalanced ']' at index ${i}`);
    }
    if (char === '[') {
      const group = variantsOf(template, i + 1, true);
      // Express fills the first group that can take a segment, so the variant keeping the earlier groups comes first.
      variants = variants.flatMap((v) => [...group.variants.map((g) => v + g), v]);
      i = group.next;
    } else if (char === '{') {
      const end = template.indexOf('}', i);
      const name = template.slice(i + 1, end);
      if (name.startsWith('*')) append('*');
      else if (MSW_NAME.test(name)) append(`:${name}`);
      else throw new MswPathError(`parameter name '${name}' cannot be written as an MSW path parameter; use letters, digits and underscores`);
      i = end + 1;
    } else {
      const literalChar = char === '\\' ? template[++i] : char;
      append(MSW_LITERAL[literalChar] ?? literalChar);
      i++;
    }
  }
  return { variants, next: i };
}

/** The MSW paths that together match an Express 5 route path: an optional group gives one path with and one without it. */
export function mswPaths(expressPath: string): string[] {
  const { variants } = variantsOf(clientPath(expressPath).template, 0, false);
  return [...new Set(variants.map((v) => (v === '' ? '/' : v)))];
}

function paramsType(expressPath: string): string {
  let wildcards = 0;
  const names = clientPath(expressPath).placeholders.map((p) => literal(p.splat ? String(wildcards++) : p.name));
  return `PathParams<${names.length > 0 ? names.join(' | ') : 'never'}>`;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const member = (name: string, optional: boolean): string => `${optional ? '?' : ''}${IDENTIFIER.test(name) ? '.' + name : (optional ? '.' : '') + '[' + literal(name) + ']'}`;

const PAGE_REPLY = [
  '/** The reply of a `@Paged()` list: the rows as the body, the total or the next cursor in a header. `param` is the query parameter that takes the cursor. */',
  "export function pageReply<T extends JsonBodyType>(page: { items: T; total?: number; next?: string | null }, param = 'after'): HttpResponse<T> {",
  '  const headers = new Headers();',
  "  if (page.total !== undefined) headers.set('X-Total-Count', String(page.total));",
  "  if (typeof page.next === 'string') headers.set('Link', `<?${new URLSearchParams({ [param]: page.next })}>; rel=\"next\"`);",
  '  return HttpResponse.json(page.items, { headers });',
  '}',
  '',
];

function mockReply({ returns, headerPage }: RouteModel, ids: string): string {
  if (returns === 'void') return '() => new HttpResponse(null, { status: 204 })';
  const data = `(await mocked(${ids})) as Reply<${ids}>`;
  if (!headerPage) return `async () => HttpResponse.json(${data})`;
  return `async () => pageReply(${data}${headerPage.kind === 'cursor' ? `, ${literal(headerPage.param)}` : ''})`;
}

/**
 * Prints `client.msw.ts`: one MSW handler per route, answering with the mock data of `client.mocks.ts`.
 * `msw` is imported here and nowhere else.
 */
export function emitMsw(model: ClientModel, clientModule = './client.js', mocksModule = './client.mocks.js'): MswEmitResult {
  const overrides: string[] = [];
  const handlers: string[] = [];
  const diagnostics: GeneratorDiagnostic[] = [];
  for (const controller of model.controllers) {
    const members: string[] = [];
    for (const route of controller.routes) {
      const ids = `${literal(controller.key)}, ${literal(route.name)}`;
      let paths: string[];
      try {
        paths = mswPaths(route.fullPath);
      } catch (e) {
        if (!(e instanceof MswPathError)) throw e;
        const label = `${controller.key}.${route.name}`;
        diagnostics.push({ code: 'MSW001', severity: 'warning', schema: label, pointer: '', message: `no MSW handler for ${controller.entry.className}.${route.name} (${route.method.toUpperCase()} ${route.fullPath}): ${e.message}` });
        continue;
      }
      const params = paramsType(route.fullPath);
      const body = `Reply<${ids}>${route.headerPage ? "['items']" : ''}`;
      const resolver = `HttpResponseResolver<${params}, DefaultBodyType, ${body}>`;
      members.push(`    ${propertyKey(route.name)}?: ${resolver};`);
      const access = `overrides${member(controller.key, false)}${member(route.name, true)} ?? (${mockReply(route, ids)})`;
      for (const path of paths) {
        handlers.push(`    http.${route.method}<${params}, DefaultBodyType, ${body}>(base + ${literal(path)}, ${access}),`);
      }
    }
    if (members.length > 0) overrides.push(`  ${propertyKey(controller.key)}?: {\n${members.join('\n')}\n  };`);
  }
  const lines = [
    companionHeader('msw', model),
    `import { http, HttpResponse, type DefaultBodyType, type HttpResponseResolver, type JsonBodyType, type PathParams, type RequestHandler } from 'msw';`,
    `import type { AppClient, manifestHash } from '${clientModule}';`,
    `import { createMockAppClient } from '${mocksModule}';`,
    '',
    ...manifestHashCheck(model),
    '',
    '// The body type of a route\'s reply; a route with no reply answers 204.',
    'type Reply<C extends keyof AppClient, H extends keyof AppClient[C]> = AppClient[C][H] extends (...args: never[]) => Promise<infer R>',
    '  ? [R] extends [void]',
    '    ? undefined',
    '    : R extends JsonBodyType',
    '      ? R',
    '      : JsonBodyType',
    '  : never;',
    '',
    overrides.length > 0 ? `export interface AppHandlerOverrides {\n${overrides.join('\n')}\n}` : 'export type AppHandlerOverrides = Record<string, never>;',
    '',
    `const fake = createMockAppClient({}, { fallback: 'mock' }) as unknown as Record<string, Record<string, () => Promise<unknown>>>;`,
    '',
    'function mocked(controller: string, handler: string): Promise<unknown> {',
    '  return fake[controller][handler]();',
    '}',
    '',
    ...(model.controllers.some((c) => c.routes.some((r) => r.headerPage)) ? PAGE_REPLY : []),
    'export function createAppHandlers(baseUrl: string, overrides: AppHandlerOverrides = {}): RequestHandler[] {',
    "  const base = baseUrl.replace(/\\/+$/, '');",
    handlers.length > 0 ? `  return [\n${handlers.join('\n')}\n  ];` : '  void overrides;\n  void base;\n  return [];',
    '}',
  ];
  return { contents: `${lines.join('\n')}\n`, diagnostics };
}
