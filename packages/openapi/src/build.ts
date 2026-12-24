import { publishedManifest } from '@spinajs/manifest';
import type { Manifest } from '@spinajs/manifest';
import type { OpenAPIV3_1 } from 'openapi-types';
import { createComponentRegistry } from './components.js';
import { buildPaths, operationId } from './paths.js';
import { FALLBACK_PROBLEM_SCHEMA } from './problem.js';
import { validateRefs } from './refs.js';
import { undeclaredSchemes } from './security.js';

export interface OpenApiOptions {
  title: string;
  version: string;
  servers?: { url: string; description?: string }[];
  securitySchemes?: Record<string, OpenAPIV3_1.SecuritySchemeObject>;
  /** `$id` of the problem+json schema; default 'spinajs/http/ProblemDetails'. */
  errorSchemaId?: string;
  /** Document-wide requirement; defaults to the first of `securitySchemes`. Anonymous operations opt out with `security: []`. */
  security?: OpenAPIV3_1.SecurityRequirementObject[];
  /** Body of the problem+json schema, used when `manifest.schemas` does not hold `errorSchemaId`; defaults to the RFC 9457 shape `@spinajs/http` emits. */
  errorSchema?: Record<string, unknown>;
  /** Prepended to every path as written, e.g. where a proxy mounts the app. */
  basePath?: string;
  /** The app's `http.controllers.route.prefix`, applied to every route as the router applies it. */
  routePrefix?: string;
  /** false when the app runs with `http.etag: false`: no `ETag` and no 304 are documented. Default true. */
  etag?: boolean;
  /** Told once for each scheme that `@security` tags name and `securitySchemes` does not declare. */
  warn?: (message: string) => void;
}

const DEFAULT_ERROR_SCHEMA_ID = 'spinajs/http/ProblemDetails';

function schemasWithError(manifest: Manifest, errorSchemaId: string, errorSchema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (Object.hasOwn(manifest.schemas, errorSchemaId)) return manifest.schemas;
  return { ...manifest.schemas, [errorSchemaId]: errorSchema ?? FALLBACK_PROBLEM_SCHEMA };
}

function topLevelSecurity(options: OpenApiOptions): OpenAPIV3_1.SecurityRequirementObject[] | undefined {
  if (options.security) return options.security;
  const [first] = Object.keys(options.securitySchemes ?? {});
  return first === undefined ? undefined : [{ [first]: [] }];
}

function warnUndeclaredSchemes(manifest: Manifest, schemes: ReadonlySet<string>, warn: (message: string) => void): void {
  for (const [name, used] of undeclaredSchemes(manifest, schemes)) {
    const [first] = used;
    warn(`@security names the scheme '${name}', which securitySchemes does not declare: left out of ${used.length} operation(s), such as ${operationId(first.controller, first.route)}`);
  }
}

export function manifestToOpenApi(fullManifest: Manifest, options: OpenApiOptions): OpenAPIV3_1.Document {
  const manifest = publishedManifest(fullManifest);
  const errorSchemaId = options.errorSchemaId ?? DEFAULT_ERROR_SCHEMA_ID;
  const registry = createComponentRegistry(schemasWithError(manifest, errorSchemaId, options.errorSchema));
  const securitySchemes = new Set(Object.keys(options.securitySchemes ?? {}));
  const paths = buildPaths(manifest, registry, { errorSchemaId, basePath: options.basePath ?? '', routePrefix: options.routePrefix, etag: options.etag !== false, securitySchemes });
  if (options.warn) warnUndeclaredSchemes(manifest, securitySchemes, options.warn);
  const tagNames = manifest.controllers.flatMap((c) => [c.className.replace(/Controller$/, ''), ...c.routes.flatMap((r) => r.doc?.tags ?? [])]);
  const tags = [...new Set(tagNames)].sort().map((name) => ({ name }));
  const security = topLevelSecurity(options);
  const document: OpenAPIV3_1.Document = {
    openapi: '3.1.0',
    info: { title: options.title, version: options.version, 'x-spinajs-manifest-hash': manifest.hash } as OpenAPIV3_1.InfoObject,
    ...(options.servers ? { servers: options.servers } : {}),
    tags,
    ...(security ? { security } : {}),
    paths,
    components: {
      schemas: registry.schemas() as Record<string, OpenAPIV3_1.SchemaObject>,
      ...(options.securitySchemes ? { securitySchemes: options.securitySchemes } : {}),
    },
  };
  validateRefs(document);
  return document;
}
