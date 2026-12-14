import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { requireTenant } from '@spinajs/tenancy';
import { Team, TeamService } from '@spinajs/teams';
import type { PurgeReport } from '@spinajs/teams';
import { DateTime } from 'luxon';

/**
 * Purges every team of the current tenant, with its sub-teams, groups, invitations and authz scopes; for the deletion of
 * the tenant. The teams are marked deleted long ago first, so `TeamService.purgeDue` takes every one of them.
 */
export async function purgeTenantTeams(): Promise<PurgeReport> {
  requireTenant();
  await runWithPrincipal(SYSTEM, async () => {
    await Team.update({ deleted_at: DateTime.fromMillis(0) }).where(true);
  });
  return DI.resolve(TeamService).purgeDue(new Date());
}
