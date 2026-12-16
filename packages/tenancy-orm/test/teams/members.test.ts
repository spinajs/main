import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessDenied } from '@spinajs/authz';
import type { Principal, PrincipalRef } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import type { TeamService } from '@spinajs/teams';

import { TENANT_ADMIN_ROLE, TenantMembership, tenantResource } from '../../src/authz/index.js';
import { TeamsTenantMembership } from '../../src/teams/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const refOf = (p: Principal): PrincipalRef => ({ type: p.type, id: p.id });

describe('TenantMembership with teams inside tenants', function () {
  this.timeout(60000);
  let teams: TeamService;
  const acmeAdmin = person('acme-admin');

  before(async () => {
    await teamsStack();
    teams = await teamService();
    await grant(acmeAdmin, TENANT_ADMIN_ROLE, tenantResource('acme'));
  });

  it('is the teams variant, whose removal also takes the member out of the tenant teams', async () => {
    const members = await DI.resolve(TenantMembership);
    expect(members).to.be.instanceOf(TeamsTenantMembership);

    const leaver = person('leaver');
    const team = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'membership-leaving', name: 'Leaving' }));
    await members.add(acmeAdmin, 'acme', leaver);
    await inTenant('acme', () => teams.addTeamMember(acmeAdmin, team.id, refOf(leaver)));

    await expect(members.remove(person('nobody'), 'acme', leaver)).to.be.rejectedWith(AccessDenied);
    await expect(members.remove(acmeAdmin, 'globex', leaver)).to.be.rejectedWith(AccessDenied);
    await members.remove(acmeAdmin, 'acme', leaver);

    const { authz } = await teamsStack();
    expect(await authz.can(leaver, 'tenant:enter', tenantResource('acme'))).to.eq(false);
    expect(await inTenant('acme', () => authz.can(leaver, 'team:read', { type: 'team', id: team.id }))).to.eq(false);
  });
});
