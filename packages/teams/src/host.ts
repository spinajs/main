import { AuthzDomains, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzCommand, AuthzCommandResult, AuthzService, Permission, Principal, ResourceRef } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { InvitationAcceptance, TeamMembershipHook, TeamRootScope } from './ports.js';

/** The domain authz-orm keeps the teams' ancestors in. */
export async function teamsDomain(): Promise<string> {
  const cfg = (await DI.resolve(Configuration)) as Configuration;
  return cfg.get<string>(['authz', 'orm', 'domain']);
}

export async function domainService(): Promise<AuthzService> {
  return (await DI.resolve(AuthzDomains)).service(await teamsDomain());
}

export async function domainContainer(): Promise<IContainer> {
  return (await DI.resolve(AuthzDomains)).container(await teamsDomain());
}

export const asSystem = <T>(fn: () => Promise<T>): Promise<T> => runWithPrincipal(SYSTEM, fn);

/** @throws AccessDenied */
export async function assertAllowed(actor: Principal, permission: Permission, resource: ResourceRef): Promise<void> {
  await (await domainService()).assert(actor, permission, resource);
}

/** One AuthzAdmin batch; the first failed command is thrown as AuthzAdminFailure. */
export async function execute(actor: Principal, commands: readonly AuthzCommand[], reason: string, opts: { readonly dryRun?: boolean } = {}): Promise<readonly AuthzCommandResult[]> {
  if (commands.length === 0) return [];
  return (await domainService()).admin().executeOrThrow(actor, commands, { reason, ...(opts.dryRun ? { dryRun: true } : {}) });
}

/** Resolved on every call: a bridge imported after teams registers its own. */
export const rootScope = (): TeamRootScope => DI.resolve(TeamRootScope);

export const membershipHook = (): TeamMembershipHook => DI.resolve(TeamMembershipHook);

/**
 * Runs `commands` as `actor`. With commands a TeamMembershipHook added, the actor's commands are judged in a dry run and
 * all run as one SYSTEM batch, so the join and what it implies commit together.
 */
export async function executeJoin(actor: Principal, commands: readonly AuthzCommand[], extra: readonly AuthzCommand[], reason: string): Promise<void> {
  if (extra.length === 0) {
    await execute(actor, commands, reason);
    return;
  }
  await execute(actor, commands, reason, { dryRun: true });
  await execute(SYSTEM, [...extra, ...commands], reason);
}

export const invitationAcceptance = (): InvitationAcceptance => DI.resolve(InvitationAcceptance);
