import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { Team } from '@spinajs/teams';
import type { TeamService } from '@spinajs/teams';

import { TENANT_ADMIN_ROLE, tenantResource } from '../../src/authz/index.js';
import { TenantTeamsPart } from '../../src/teams/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { teamService, teamsStack } from './support/stack.js';

const initech = (state: 'active' | 'deleting') => ({ tenant: { id: 'initech', slug: 'initech', name: 'Initech', state, domains: [], settings: {} }, keep: [] });
const teamsIn = (tenant: string): Promise<number> => inTenant(tenant, () => runWithPrincipal(SYSTEM, async () => (await Team.query()).length));

describe('teams in the deletion of a tenant', function () {
  this.timeout(60000);
  let teams: TeamService;

  before(async () => {
    await teamsStack();
    teams = await teamService();
  });

  it('purges every team of the tenant inside its scope, and none of another tenant', async () => {
    const owner = person('lifecycle-owner');
    await grant(owner, TENANT_ADMIN_ROLE, tenantResource('initech'));
    await inTenant('initech', () => teams.createTeam(owner, { slug: 'lifecycle-root', name: 'Root' }));
    const globexOwner = person('lifecycle-globex-owner');
    await grant(globexOwner, TENANT_ADMIN_ROLE, tenantResource('globex'));
    await inTenant('globex', () => teams.createTeam(globexOwner, { slug: 'lifecycle-kept', name: 'Kept' }));
    const initechBefore = await teamsIn('initech');
    const globexBefore = await teamsIn('globex');
    expect(initechBefore).to.be.greaterThan(0);
    expect(globexBefore).to.be.greaterThan(0);

    const refused: unknown = await inTenant('initech', () => new TenantTeamsPart().purge(initech('active'))).catch((err: unknown) => err);
    expect(refused instanceof Error ? refused.message : '').to.include('only while it is deleting');
    const elsewhere: unknown = await inTenant('globex', () => new TenantTeamsPart().purge(initech('deleting'))).catch((err: unknown) => err);
    expect(elsewhere instanceof Error ? elsewhere.message : '').to.include('only while it is deleting');
    expect(await teamsIn('initech')).to.eq(initechBefore);
    expect(await teamsIn('globex')).to.eq(globexBefore);

    await inTenant('initech', () => new TenantTeamsPart().purge(initech('deleting')));

    expect(await teamsIn('initech')).to.eq(0);
    expect(await teamsIn('globex')).to.eq(globexBefore);
  });

  it('fails the step when a team of the tenant was not purged, so the deletion resumes with it', async () => {
    const purge = sinon.stub(teams, 'purgeDue').resolves({ purged: [], failed: ['stuck-team'] });
    try {
      const failed: unknown = await inTenant('initech', () => new TenantTeamsPart().purge(initech('deleting'))).catch((err: unknown) => err);
      expect(failed instanceof Error ? failed.message : '').to.include('1 team(s) of the tenant were not purged');
    } finally {
      purge.restore();
    }
  });
});
