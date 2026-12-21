import { randomUUID } from 'node:crypto';
import { AuthzAdminFailure, AuthzConfigError, GLOBAL } from '@spinajs/authz';
import type { AuthzAdminError, AuthzCommand, Principal } from '@spinajs/authz';
import { RoleStore } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { rootAuthzAdmin, userRef } from '@spinajs/users';

import { refusalOf } from './actor.js';

/** The AuthzAdmin batch that turns `current` into `next`: a grant per added role, a revoke per removed one. */
export function replacementCommands(uuid: string, current: readonly string[], next: readonly string[]): AuthzCommand[] {
  const subject = userRef(uuid);

  return [
    ...next.filter((r) => !current.includes(r)).map((role): AuthzCommand => ({ kind: 'assignment.grant', subject, role, scope: GLOBAL })),
    ...current.filter((r) => !next.includes(r)).map((role): AuthzCommand => ({ kind: 'assignment.revokeWhere', scope: GLOBAL, subject, role })),
  ];
}

/**
 * Runs the commands as one AuthzAdmin batch for `actor`; the first refusal is thrown as its HTTP exception
 * (see {@link refusalOf}), any other failure as the `AuthzAdminFailure` it is.
 */
export async function executeAsActor(actor: Principal, commands: readonly AuthzCommand[], opts: { reason: string; dryRun?: boolean }): Promise<void> {
  if (commands.length === 0) {
    return;
  }

  try {
    await (await rootAuthzAdmin()).executeOrThrow(actor, commands, { reason: opts.reason, dryRun: opts.dryRun === true });
  } catch (err) {
    throw err instanceof AuthzAdminFailure ? (refusalOf(err) ?? err) : err;
  }
}

/** The role definitions of the authz-rbac `RoleStore`, the store the RBAC model reads; no fallback to raw configuration. */
async function roleDefinitions(): Promise<Array<{ name: string; assignable?: boolean }>> {
  if (!DI.RootContainer.hasRegistered(RoleStore)) {
    throw new AuthzConfigError('users-http: no RoleStore is registered; register the authz-rbac stores (registerRbacStores) before reading role definitions');
  }

  const { roles } = await ((await DI.resolve(RoleStore)) as RoleStore).load();
  return roles.map((r) => ({ name: r.name, assignable: r.assignable }));
}

/** Names of every configured role, assignable or not. */
export async function configuredRoleNames(): Promise<string[]> {
  return (await roleDefinitions()).map((r) => r.name);
}

/** Names of the configured roles that may be assigned at all (`assignable` is not false). */
async function assignableDefinitions(): Promise<string[]> {
  return (await roleDefinitions()).filter((r) => r.assignable !== false).map((r) => r.name);
}

/** Why AuthzAdmin would refuse `actor` a grant of `role` at GLOBAL; undefined when it would not. */
async function grantRefusal(actor: Principal, role: string, reason: string): Promise<AuthzAdminError | undefined> {
  // Any subject will do; a dry run writes nothing.
  const [result] = await (await rootAuthzAdmin()).execute(actor, [{ kind: 'assignment.grant', subject: userRef(randomUUID()), role, scope: GLOBAL }], { reason, dryRun: true });
  return result.ok ? undefined : result.error;
}

/** The roles `actor` may grant at GLOBAL: those whose dry-run grant AuthzAdmin accepts. */
export async function assignableRoles(actor: Principal): Promise<string[]> {
  const allowed: string[] = [];

  for (const role of await assignableDefinitions()) {
    if (!(await grantRefusal(actor, role, 'users-http:assignable-roles'))) {
      allowed.push(role);
    }
  }

  return allowed;
}

/**
 * Refuses to take away a role `actor` may not grant. AuthzAdmin's guard ranks a removal only on a ladder, so a role on
 * none, such as an app's top role, would go to any holder of authz:assignments.manage.
 */
export async function assertRevocable(actor: Principal, removed: readonly string[]): Promise<void> {
  for (const role of removed) {
    const refusal = await grantRefusal(actor, role, 'users-http:revocable-roles');
    // Only escalation: a role no store defines any more must stay removable.
    if (refusal?.code === 'escalation') {
      throw new Forbidden(`may not take away ${role}: ${refusal.message}`, new AuthzAdminFailure(refusal.code, refusal.message, refusal.field));
    }
  }
}
