import { principalKey } from '@spinajs/authz';
import type { AuthzCommand, PrincipalRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { currentTenant } from '@spinajs/tenancy';
import { GROUP_TYPE, TEAM_TYPE } from '@spinajs/teams';

import { tenantResource } from '../authz/names.js';
import { grantsTenantRole, holdsTenantRole, isPrincipal } from './membership.js';

/** The principal a command gives a role at a team or a group, or undefined. */
function joinerOf(c: AuthzCommand): PrincipalRef | undefined {
  if (c.kind === 'assignment.grant' && (c.scope.type === TEAM_TYPE || c.scope.type === GROUP_TYPE) && isPrincipal(c.subject)) return c.subject;
  if (c.kind === 'set.addMember' && (c.set.scope.type === TEAM_TYPE || c.set.scope.type === GROUP_TYPE)) return c.member;
  return undefined;
}

/**
 * Inside a tenant, a role at a team or a group goes only to a principal that holds a tenant role, or that the same batch
 * makes a member of the tenant (the SYSTEM batch of a join through `@spinajs/teams`). A dry run is not judged:
 * `@spinajs/teams` dry-runs the actor's own commands before the batch that adds `tenant.member`.
 */
@Injectable(ActionHook)
export class TenantTeamGrantHook extends ActionHook<'authz.admin.batch'> {
  readonly actions: readonly ActionPattern[] = ['authz.admin.batch'];

  async before(ctx: BeforeContext<'authz.admin.batch'>): Promise<void> {
    const id = currentTenant()?.id;
    if (id === undefined || ctx.input.opts?.dryRun === true) return;
    const tenant = tenantResource(id);
    const admitted = new Set(ctx.input.commands.filter((c) => grantsTenantRole(c, tenant)).flatMap((c) => (isPrincipal(c.subject) ? [principalKey(c.subject)] : [])));
    for (const c of ctx.input.commands) {
      const joiner = joinerOf(c);
      if (joiner === undefined || admitted.has(principalKey(joiner)) || (await holdsTenantRole(joiner, tenant))) continue;
      ctx.refuse('not_a_tenant_member', `${principalKey(joiner)} is no member of tenant ${id}: add it through @spinajs/teams, or grant it a tenant role first`);
    }
  }
}
