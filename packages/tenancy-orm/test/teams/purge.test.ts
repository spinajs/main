import 'mocha';
import { expect } from 'chai';

import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { Group, Team } from '@spinajs/teams';
import type { GroupService, TeamService } from '@spinajs/teams';

import { TENANT_ADMIN_ROLE, tenantResource } from '../../src/authz/index.js';
import { purgeTenantTeams } from '../../src/teams/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { groupService, teamService, teamsStack } from './support/stack.js';

const countIn = (tenant: string, model: typeof Team | typeof Group): Promise<number> => inTenant(tenant, () => runWithPrincipal(SYSTEM, async () => (await model.query()).length));
// [Reconciled 2026-12-03] RC-25: the other tenant's teams are counted live (deleted_at IS NULL), and one exists.
const liveTeamsIn = (tenant: string): Promise<number> => inTenant(tenant, () => runWithPrincipal(SYSTEM, async () => (await Team.query().whereNull('deleted_at')).length));

describe('purging the teams of a deleted tenant', function () {
  this.timeout(60000);
  let teams: TeamService;
  let groups: GroupService;

  before(async () => {
    await teamsStack();
    teams = await teamService();
    groups = await groupService();
  });

  it('purges every team and group of the tenant and nothing of another', async () => {
    const owner = person('initech-owner');
    await grant(owner, TENANT_ADMIN_ROLE, tenantResource('initech'));
    const globexOwner = person('globex-owner');
    await grant(globexOwner, TENANT_ADMIN_ROLE, tenantResource('globex'));
    await inTenant('globex', () => teams.createTeam(globexOwner, { slug: 'kept', name: 'Kept' }));
    const root = await inTenant('initech', () => teams.createTeam(owner, { slug: 'root', name: 'Root' }));
    await inTenant('initech', () => teams.createTeam(owner, { slug: 'child', name: 'Child', parentId: root.id }));
    await inTenant('initech', () => groups.createGroup(owner, root.id, { slug: 'crew', name: 'Crew' }));
    const globexBefore = await liveTeamsIn('globex');
    expect(globexBefore).to.be.greaterThan(0);

    const report = await inTenant('initech', () => purgeTenantTeams());

    expect(report.failed).to.deep.eq([]);
    expect(report.purged).to.include(root.id);
    expect(await countIn('initech', Team)).to.eq(0);
    expect(await countIn('initech', Group)).to.eq(0);
    expect(await liveTeamsIn('globex')).to.eq(globexBefore);
  });
});
