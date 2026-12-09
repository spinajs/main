import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessDenied } from '@spinajs/authz';
import type { Principal, PrincipalRef } from '@spinajs/authz';
import { tenantRecord } from '@spinajs/tenancy';
import type { GroupService, TeamService } from '@spinajs/teams';

import { AuthzTenantAccess, TENANT_ADMIN_ROLE, tenantResource } from '../../src/authz/index.js';
import { removeTenantMember } from '../../src/teams/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { groupService, teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const refOf = (p: Principal): PrincipalRef => ({ type: p.type, id: p.id });

describe('removing a principal from a tenant', function () {
  this.timeout(60000);
  let teams: TeamService;
  let groups: GroupService;
  const acmeAdmin = person('acme-admin');
  const globexAdmin = person('globex-admin');

  before(async () => {
    await teamsStack();
    teams = await teamService();
    groups = await groupService();
    await grant(acmeAdmin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    await grant(globexAdmin, TENANT_ADMIN_ROLE, tenantResource('globex'));
  });

  it('revokes what it holds at the tenant, its teams and its groups, and nothing elsewhere', async () => {
    const leaver = person('leaver');
    const team = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'leaving', name: 'Leaving' }));
    const group = await inTenant('acme', () => groups.createGroup(acmeAdmin, team.id, { slug: 'crew', name: 'Crew' }));
    const elsewhere = await inTenant('globex', () => teams.createTeam(globexAdmin, { slug: 'staying', name: 'Staying' }));
    await inTenant('acme', () => teams.addTeamMember(acmeAdmin, team.id, refOf(leaver)));
    await inTenant('acme', () => groups.addGroupMember(acmeAdmin, group.id, refOf(leaver)));
    await inTenant('globex', () => teams.addTeamMember(globexAdmin, elsewhere.id, refOf(leaver)));

    const report = await inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(leaver)));

    expect(report.tenant).to.eq('acme');
    expect(report.scopes).to.include.members([`team:${team.id}`, 'tenant:acme']);
    expect(report.sets).to.have.length(1);
    const { authz } = await teamsStack();
    expect(await new AuthzTenantAccess().canEnter(leaver, tenantRecord({ id: 'acme' }))).to.eq(false);
    // The checks read the team and group rows, which only their own tenant sees.
    expect(await inTenant('acme', () => authz.can(leaver, 'team:read', { type: 'team', id: team.id }))).to.eq(false);
    expect(await inTenant('acme', () => authz.can(leaver, 'group:read', { type: 'group', id: group.id }))).to.eq(false);
    expect(await inTenant('globex', () => authz.can(leaver, 'team:read', { type: 'team', id: elsewhere.id }))).to.eq(true);
  });

  it('needs tenant:members.remove at the tenant', async () => {
    const target = person('target');
    await expect(inTenant('acme', () => removeTenantMember(person('nobody'), refOf(target)))).to.be.rejectedWith(AccessDenied);
    await expect(inTenant('globex', () => removeTenantMember(acmeAdmin, refOf(target)))).to.be.rejectedWith(AccessDenied);
  });

  it('does nothing for a principal that holds nothing in the tenant', async () => {
    const report = await inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(person('ghost'))));
    expect(report).to.deep.eq({ tenant: 'acme', scopes: [], sets: [] });
  });
});
