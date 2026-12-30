import type { ControllerEntry, RouteEntry } from '@spinajs/manifest';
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
 * Same vendor extensions `@spinajs/authz-http` writes through swaggerAccess(), so snapshots stay comparable, except
 * `x-authz-permission: []` with no `x-authz-resource` for a rule whose permissions the build could not read.
 */
export function applyAccess(operation: OpenAPIV3_1.OperationObject, route: RouteEntry, controller: ControllerEntry): void {
  const op = operation as Record<string, unknown>;
  if (isAnonymous(route, controller)) {
    op['x-authz-anonymous'] = true;
    operation.security = [];
    return;
  }
  const permissions = ruleOf(route, controller);
  if (permissions === undefined) {
    if (isPublic(route, controller)) operation.security = [];
    return;
  }
  op['x-authz-permission'] = [...permissions];
  if (permissions.length === 0) return;
  const first = permissions[0];
  const colon = first.indexOf(':');
  op['x-authz-resource'] = { type: colon < 0 ? first : first.slice(0, colon) };
}
