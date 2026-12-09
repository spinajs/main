import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessDenied, SYSTEM } from '@spinajs/authz';
import type { Principal, PrincipalRef } from '@spinajs/authz';
import { tenantRecord } from '@spinajs/tenancy';
import type { GroupService, InvitationService, TeamService } from '@spinajs/teams';

import { AuthzTenantAccess, TENANT_ADMIN_ROLE, TENANT_MEMBER_ROLE, tenantResource, tenantsOf } from '../../src/authz/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { groupService, invitationService, teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const refOf = (p: Principal): PrincipalRef => ({ type: p.type, id: p.id });
const entersAcme = (p: Principal): Promise<boolean> => new AuthzTenantAccess().canEnter(p, tenantRecord({ id: 'acme' }));

describe('joining a team of a tenant', function () {
  this.timeout(60000);
  let teams: TeamService;
  let groups: GroupService;
  let invitations: InvitationService;
  let teamId: string;
  const tenantAdmin = person('tenant-admin');
  const teamAdmin = person('team-admin');

  before(async () => {
    await teamsStack();
    teams = await teamService();
    groups = await groupService();
    invitations = await invitationService();
    await grant(tenantAdmin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    teamId = (await inTenant('acme', () => teams.createTeam(tenantAdmin, { slug: 'joiners', name: 'Joiners' }))).id;
    await inTenant('acme', () => teams.addTeamMember(tenantAdmin, teamId, refOf(teamAdmin), 'team.admin'));
  });

  it('makes a newcomer a member of the tenant when a team admin adds them', async () => {
    const newcomer = person('newcomer');
    expect(await entersAcme(teamAdmin)).to.eq(true);

    await inTenant('acme', () => teams.addTeamMember(teamAdmin, teamId, refOf(newcomer)));

    expect(await entersAcme(newcomer)).to.eq(true);
    expect((await tenantsOf(newcomer)).map((t) => t.id)).to.deep.eq(['acme']);
  });

  it('needs team:members.admit for a newcomer, not for a member of the tenant', async () => {
    const helper = person('helper');
    // The admin guard lets an actor grant a ladder role only at or below its own rank on that ladder
    // (authz-rbac/src/admin/guard.ts:184-191, :286-295): team.helper is on no ladder, so the helper is a team.member too.
    await grant(helper, 'team.member', { type: 'team', id: teamId });
    await grant(helper, 'team.helper', { type: 'team', id: teamId });
    const stranger = person('stranger');
    const member = person('member');
    await grant(member, TENANT_MEMBER_ROLE, tenantResource('acme'));

    await expect(inTenant('acme', () => teams.addTeamMember(helper, teamId, refOf(stranger)))).to.be.rejectedWith(AccessDenied);
    expect(await entersAcme(stranger)).to.eq(false);
    await inTenant('acme', () => teams.addTeamMember(helper, teamId, refOf(member)));
  });

  it('makes a member of the tenant out of whoever accepts an invitation, judged by its creator', async () => {
    const { token } = await inTenant('acme', () => invitations.create(teamAdmin, { teamId, role: 'team.member' }));
    const guest = person('guest');

    await inTenant('acme', () => invitations.accept(guest, token));

    expect(await entersAcme(guest)).to.eq(true);
  });

  it('makes a member of the tenant out of someone added to a group', async () => {
    const group = await inTenant('acme', () => groups.createGroup(teamAdmin, teamId, { slug: 'crew', name: 'Crew' }));
    const crew = person('crew');

    await inTenant('acme', () => groups.addGroupMember(teamAdmin, group.id, refOf(crew)));

    expect(await entersAcme(crew)).to.eq(true);
  });

  it('keeps the tenant membership of someone who leaves the team', async () => {
    const leaver = person('leaver');
    await inTenant('acme', () => teams.addTeamMember(teamAdmin, teamId, refOf(leaver)));

    await inTenant('acme', () => teams.removeTeamMember(teamAdmin, teamId, refOf(leaver)));

    expect(await entersAcme(leaver)).to.eq(true);
  });

  it('asks nothing of SYSTEM', async () => {
    const quiet = person('quiet');
    await inTenant('acme', () => teams.addTeamMember(SYSTEM, teamId, refOf(quiet)));
    expect(await entersAcme(quiet)).to.eq(true);
  });
});
