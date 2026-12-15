import { principalKey } from '@spinajs/authz';
import type { AuthzCommand, PrincipalRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { currentTenant } from '@spinajs/tenancy';
import { GROUP_TYPE, TEAM_TYPE } from '@spinajs/teams';

import { tenantResource } from '../authz/names.js';
import { fieldOf, holdsTenantRole, principalOf, tenantGrantee } from './membership.js';

const atTeamOrGroup = (scope: unknown): boolean => {
  const type = fieldOf(scope, 'type');
  return type === TEAM_TYPE || type === GROUP_TYPE;
};

/**
 * The principal a command gives a role at a team or a group, or undefined. The batch hook runs before AuthzAdmin
 * validates the commands: one it cannot read is left to that validation, which names the bad field.
 */
function joinerOf(c: AuthzCommand): PrincipalRef | undefined {
  if (c.kind === 'assignment.grant' && atTeamOrGroup(fieldOf(c, 'scope'))) return principalOf(fieldOf(c, 'subject'));
  if (c.kind === 'set.addMember' && atTeamOrGroup(fieldOf(fieldOf(c, 'set'), 'scope'))) return principalOf(fieldOf(c, 'member'));
  return undefined;
}

/**
 * Inside a tenant, a role at a team or a group goes only to a principal that holds a tenant role, or that the same batch
 * makes a member of the tenant (the SYSTEM batch of a join through `@spinajs/teams`). A dry run is not judged:
 * `@spinajs/teams` dry-runs the actor's own commands before the batch that adds `tenant.member`, so a dry run of a raw
 * grant to a non-member answers ok and the real call is refused.
 */
@Injectable(ActionHook)
export class TenantTeamGrantHook extends ActionHook<'authz.admin.batch'> {
  readonly actions: readonly ActionPattern[] = ['authz.admin.batch'];

  async before(ctx: BeforeContext<'authz.admin.batch'>): Promise<void> {
    const id = currentTenant()?.id;
    if (id === undefined || ctx.input.opts?.dryRun === true) return;
    const tenant = tenantResource(id);
    const admitted = new Set(ctx.input.commands.flatMap((c) => {
      const grantee = tenantGrantee(c, tenant);
      return grantee ? [principalKey(grantee)] : [];
    }));
    for (const c of ctx.input.commands) {
      const joiner = joinerOf(c);
      if (joiner === undefined || admitted.has(principalKey(joiner)) || (await holdsTenantRole(joiner, tenant))) continue;
      ctx.refuse('not_a_tenant_member', `${principalKey(joiner)} is no member of tenant ${id}: add it through @spinajs/teams, or grant it a tenant role first`);
    }
  }
}
