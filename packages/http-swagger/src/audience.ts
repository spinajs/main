import { isPrincipal } from '@spinajs/principal';
import { ACCESS_LINE_PREFIX } from './access.js';
import type { IOpenApiDocument, IOpenApiOperation } from './interfaces.js';

/** Who reads the document: a signed-in caller gets it whole, anyone else without access details. */
export type SwaggerAudience = 'signed-in' | 'anonymous';

const ACCESS_EXTENSION_PREFIX = 'x-authz-';

/**
 * Reads the caller from `req.storage`: authz-http's `Principal`, else authn-http's `AuthnPrincipal`. By key, because
 * importing authz-http would boot authz in apps that have none.
 */
export function audienceOf(storage: object = {}): SwaggerAudience {
  const { Principal, AuthnPrincipal }: { Principal?: unknown; AuthnPrincipal?: unknown } = storage;
  const caller = Principal ?? AuthnPrincipal;
  // authz-http's anonymous principal is a principal too, so only `authenticated` counts
  return isPrincipal(caller) && caller.authenticated ? 'signed-in' : 'anonymous';
}

function dropAccessLine(operation: IOpenApiOperation): void {
  const kept = operation.description?.split('\n\n').filter((paragraph) => !paragraph.startsWith(ACCESS_LINE_PREFIX));
  if (kept?.length) operation.description = kept.join('\n\n');
  else delete operation.description;
}

/**
 * A copy of `spec` for a caller who is not signed in: no `x-authz-*` key anywhere (from `@Access`, the manifest or a
 * middleware) and no access paragraph. `401`/`403` responses and `security` stay: clients need them to call the API.
 */
export function withoutAccessDetails(spec: IOpenApiDocument): IOpenApiDocument {
  // Through JSON, as the document is sent: structuredClone refuses the lazy proxies a ConfigVar leaves in it.
  const copy: IOpenApiDocument = JSON.parse(JSON.stringify(spec, (key, value: unknown) => (key.startsWith(ACCESS_EXTENSION_PREFIX) ? undefined : value)));
  for (const item of Object.values(copy.paths)) {
    Object.values(item).forEach(dropAccessLine);
  }
  return copy;
}
