import { AuthzAdminFailure, AuthzConfigError, GLOBAL, adminContainer, resourceKey } from '@spinajs/authz';
import type { AdminContext, ResourceRef } from '@spinajs/authz';
import { typesAbove } from '@spinajs/authz-orm/entries';
import { Configuration } from '@spinajs/configuration';

import type { AssignmentSubject } from '../contracts.js';
import { RbacModel } from '../model/model.js';
import { SETS_WITHIN_KEY, readSetsWithin, setsWithinIn } from '../model/sets-within.js';
import { quote } from './common.js';
import { isSetSubject } from './rows.js';

/** The key as the domain's RbacModel compiles it into the IR; the admin container's Configuration only where the domain compiles none. */
export async function setsWithinOf(ctx: AdminContext): Promise<readonly string[]> {
  const model = ctx.authz.models().find((m) => m instanceof RbacModel);
  if (model !== undefined && typeof ctx.authz.irContext === 'function') return setsWithinIn(ctx.authz.irContext(model));
  const container = adminContainer(ctx);
  const configuration = container.hasRegistered(Configuration) ? await container.resolve<Configuration>(Configuration) : undefined;
  return readSetsWithin(configuration?.get<unknown>(SETS_WITHIN_KEY));
}

/**
 * The members of a set that lies under an object of a `setsWithin` type are that object's people: the set is granted a
 * role only at that object or below it. The RBAC IR states the same rule (`RelationDef.setsWithin`). A scope whose NOT
 * NULL parents lead to a listed type (authz-orm's entries) and whose ancestors hold none has lost its ancestor link: it
 * is refused, not judged as lying under nothing.
 * @throws AuthzAdminFailure `forbidden` (field `subject.set.scope`, or `scope` for the target)
 */
export async function checkSetWithin(subject: AssignmentSubject, scope: ResourceRef, ctx: AdminContext): Promise<void> {
  if (!isSetSubject(subject)) return;
  const within = await setsWithinOf(ctx);
  if (within.length === 0) return;
  if (typeof ctx.authz.ancestors !== 'function') throw new AuthzConfigError(`Authz domain ${quote(ctx.domain)}: ${SETS_WITHIN_KEY} needs an AuthzService with ancestors()`);
  const set = subject.set;
  if (set.scope.type === GLOBAL.type) return;
  const above = await ctx.authz.ancestors(set.scope);
  if (above === null) throw new AuthzAdminFailure('forbidden', `${SETS_WITHIN_KEY}: ${resourceKey(set.scope)} is unknown, so the tenant of its ${quote(set.role)} set cannot be told`, 'subject.set.scope');
  requireLinks(set.scope, above, within, 'subject.set.scope');
  const confining = above.filter((r) => within.includes(r.type));
  if (confining.length === 0) return;
  const targetAbove = await ctx.authz.ancestors(scope);
  // An unknown target has no link to miss: it is refused below as lying outside the set's object.
  if (targetAbove !== null) requireLinks(scope, targetAbove, within, 'scope');
  const target = new Set((targetAbove ?? []).map(resourceKey));
  const outside = confining.find((r) => !target.has(resourceKey(r)));
  if (outside !== undefined) {
    throw new AuthzAdminFailure('forbidden', `the ${quote(set.role)} set of ${resourceKey(set.scope)} belongs to ${resourceKey(outside)}; it can be granted a role only at ${resourceKey(outside)} or below it, not at ${resourceKey(scope)}`, 'subject.set.scope');
  }
}

function requireLinks(ref: ResourceRef, above: readonly ResourceRef[], within: readonly string[], field: string): void {
  const missing = typesAbove(ref.type, { required: true }).filter((t) => within.includes(t) && !above.some((r) => r.type === t));
  if (missing.length > 0) {
    throw new AuthzAdminFailure('forbidden', `${SETS_WITHIN_KEY}: ${resourceKey(ref)} has no ${missing.join(' or ')} ancestor, though every ${ref.type} lies under one; its ancestor link is missing, so the set rule cannot be judged. Rebuild the ancestors of ${ref.type} (authz:ancestors-rebuild) and grant again`, field);
  }
}
