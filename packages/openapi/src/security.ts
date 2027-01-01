import type { ControllerEntry, Manifest, RouteEntry } from '@spinajs/manifest';
import type { OpenAPIV3_1 } from 'openapi-types';

export function isAnonymous(route: RouteEntry, controller: ControllerEntry): boolean {
  return (route.allowAnonymous ?? (route.access === undefined ? controller.allowAnonymous : false)) === true;
}

function isPublic(route: RouteEntry, controller: ControllerEntry): boolean {
  return (route.public ?? (route.access === undefined ? controller.public : undefined)) !== undefined;
}

/**
 * The permissions of the route's `@Access`, else of its controller's; undefined without a rule. `[]` is a rule whose
 * permissions the build could not read (a call or an unread spread): the guard still runs.
 */
export function ruleOf(route: RouteEntry, controller: ControllerEntry): string[] | undefined {
  return route.access ?? controller.access;
}

export function permissionsOf(route: RouteEntry, controller: ControllerEntry): string[] {
  return ruleOf(route, controller) ?? [];
}

/**
 * The requirements of the route's `@security` tag, over what its marks imply. A scheme the document does not declare is
 * left out, as a reference to it would make the document invalid; undefined keeps the document-wide security.
 */
function taggedSecurity(route: RouteEntry, schemes: ReadonlySet<string>): OpenAPIV3_1.SecurityRequirementObject[] | undefined {
  const declared = route.doc?.security?.filter((requirement) => Object.keys(requirement).every((scheme) => schemes.has(scheme)));
  return declared?.length ? declared : undefined;
}

/** For each scheme a `@security` tag names and `schemes` lacks, the operations it is left out of. */
export function undeclaredSchemes(manifest: Manifest, schemes: ReadonlySet<string>): Map<string, { controller: ControllerEntry; route: RouteEntry }[]> {
  const out = new Map<string, { controller: ControllerEntry; route: RouteEntry }[]>();
  for (const controller of manifest.controllers) {
    for (const route of controller.routes) {
      if (isAnonymous(route, controller)) continue;
      for (const name of new Set(route.doc?.security?.flatMap((requirement) => Object.keys(requirement)))) {
        if (!schemes.has(name)) out.set(name, [...(out.get(name) ?? []), { controller, route }]);
      }
    }
  }
  return out;
}

/**
 * Same vendor extensions `@spinajs/authz-http` writes through swaggerAccess(), so snapshots stay comparable, except
 * `x-authz-permission: []` with no `x-authz-resource` for a rule whose permissions the build could not read.
 */
export function applyAccess(operation: OpenAPIV3_1.OperationObject, route: RouteEntry, controller: ControllerEntry, schemes: ReadonlySet<string>): void {
  const op = operation as Record<string, unknown>;
  if (isAnonymous(route, controller)) {
    op['x-authz-anonymous'] = true;
    operation.security = [];
    return;
  }
  const tagged = taggedSecurity(route, schemes);
  if (tagged) operation.security = tagged;
  const permissions = ruleOf(route, controller);
  if (permissions === undefined) {
    const open = route.doc?.security ? route.doc.security.length === 0 : isPublic(route, controller);
    if (open) operation.security = [];
    return;
  }
  op['x-authz-permission'] = [...permissions];
  if (permissions.length === 0) return;
  const first = permissions[0];
  const colon = first.indexOf(':');
  op['x-authz-resource'] = { type: colon < 0 ? first : first.slice(0, colon) };
}
