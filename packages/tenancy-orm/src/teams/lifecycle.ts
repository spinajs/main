import { Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { TenantDataPart, assertDeletingTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { purgeTenantTeams } from './purge.js';

/** The teams, sub-teams, groups and invitations of the tenant being deleted, with their authz scopes. */
@Injectable(TenantDataPart)
export class TenantTeamsPart extends TenantDataPart {
  public readonly name = 'teams';

  public readonly order = 100;

  public readonly module = '@spinajs/tenancy-orm/teams';

  public async purge(context: TenantDataPartContext): Promise<void> {
    // purgeTenantTeams() checks only that a tenant scope is open (BET7-H-F14).
    assertDeletingTenant(context, 'the teams');
    const report = await purgeTenantTeams();
    if (report.failed.length > 0) {
      throw new InvalidOperation(`tenancy-orm: ${report.failed.length} team(s) of the tenant were not purged; the deletion stops at this step and resumes with it`);
    }
  }
}
