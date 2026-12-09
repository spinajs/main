import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessDenied, AuthzAdminFailure, SYSTEM } from '@spinajs/authz';
import type { AuthzCommand, Principal, PrincipalRef } from '@spinajs/authz';
import { tenantRecord } from '@spinajs/tenancy';
import { InvitationRefused, Team } from '@spinajs/teams';
import type { GroupService, InvitationService, TeamService } from '@spinajs/teams';

import { AuthzTenantAccess, TENANT_ADMIN_ROLE, TENANT_MEMBER_ROLE, tenantResource, tenantsOf } from '../../src/authz/index.js';
import { holdsDirectly } from '../../src/teams/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { groupService, invitationService, teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const refOf = (p: Principal): PrincipalRef => ({ type: p.type, id: p.id });
const entersAcme = (p: Principal): Promise<boolean> => new AuthzTenantAccess().canEnter(p, tenantRecord({ id: 'acme' }));
const failureOf = (p: Promise<unknown>): Promise<unknown> => p.then(
  () => undefined,
  (e: unknown) => e,
);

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
    // The admin guard lets an actor grant a ladder role only at or below its own rank on that ladder (DefaultAdminGuard
    // grants and ranks): team.helper is on no ladder, so the helper is a team.member too.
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
  it('makes a member of the tenant out of a newcomer given a team role by setTeamRole, grant or transferOwnership', async () => {
    const byRole = person('by-role');
    const byGrant = person('by-grant');
    const heir = person('heir');
    const handover = await inTenant('acme', () => teams.createTeam(tenantAdmin, { slug: 'handover', name: 'Handover' }));

    await inTenant('acme', () => teams.setTeamRole(teamAdmin, teamId, refOf(byRole), 'team.member'));
    await inTenant('acme', () => teams.grant(teamAdmin, refOf(byGrant), 'team.member', { type: 'team', id: teamId }));
    await inTenant('acme', () => teams.transferOwnership(tenantAdmin, handover.id, refOf(heir)));

    expect(await entersAcme(byRole)).to.eq(true);
    expect(await entersAcme(byGrant)).to.eq(true);
    expect(await entersAcme(heir)).to.eq(true);
  });

  it('refuses a raw AuthzAdmin grant at a team of the tenant to someone who is not a member of the tenant', async () => {
    const { authz } = await teamsStack();
    const outsider = person('outsider');

    const refused = await failureOf(inTenant('acme', () => authz.admin().execute(teamAdmin, [{ kind: 'assignment.grant', subject: refOf(outsider), role: 'team.member', scope: { type: 'team', id: teamId } }])));

    expect(refused).to.be.instanceOf(AuthzAdminFailure);
    expect(refused instanceof AuthzAdminFailure ? refused.code : undefined).to.eq('hook:not_a_tenant_member');
    expect(await inTenant('acme', () => authz.can(outsider, 'team:read', { type: 'team', id: teamId }))).to.eq(false);
  });

  it("judges the actor's own command before the join: a team admin cannot add a newcomer as owner", async () => {
    const climber = person('climber');

    const refused = await failureOf(inTenant('acme', () => teams.addTeamMember(teamAdmin, teamId, refOf(climber), 'team.owner')));

    expect(refused).to.be.instanceOf(AuthzAdminFailure);
    expect(refused instanceof AuthzAdminFailure ? refused.code : undefined).to.eq('escalation');
    expect(await entersAcme(climber)).to.eq(false);
    const { authz } = await teamsStack();
    expect(await inTenant('acme', () => authz.can(climber, 'team:read', { type: 'team', id: teamId }))).to.eq(false);
  });

  it('refuses an invitation whose creator may invite but not admit a newcomer', async () => {
    const inviter = person('inviter');
    await grant(inviter, 'team.member', { type: 'team', id: teamId });
    await grant(inviter, 'team.inviter', { type: 'team', id: teamId });
    const { token } = await inTenant('acme', () => invitations.create(inviter, { teamId, role: 'team.member' }));
    const invitee = person('invitee');

    const refused = await failureOf(inTenant('acme', () => invitations.accept(invitee, token)));

    expect(refused).to.be.instanceOf(InvitationRefused);
    expect(refused instanceof InvitationRefused ? refused.code : undefined).to.eq('inviter_lost_authority');
    expect(await entersAcme(invitee)).to.eq(false);
  });

  it('asks no admission for a tenant admin, and grants it no tenant.member', async () => {
    const helper = person('helper-2');
    await grant(helper, 'team.member', { type: 'team', id: teamId });
    await grant(helper, 'team.helper', { type: 'team', id: teamId });
    const admin = person('second-admin');
    await grant(admin, TENANT_ADMIN_ROLE, tenantResource('acme'));

    await inTenant('acme', () => teams.addTeamMember(helper, teamId, refOf(admin)));

    expect(await holdsDirectly(refOf(admin), TENANT_MEMBER_ROLE, tenantResource('acme'))).to.eq(false);
  });
  it('makes a member of the tenant out of the owner a team is created for', async () => {
    const founder = person('founder');

    const team = await inTenant('acme', () => teams.createTeam(tenantAdmin, { slug: 'founded', name: 'Founded', owner: refOf(founder) }));

    expect(await entersAcme(founder)).to.eq(true);
    const { authz } = await teamsStack();
    expect(await inTenant('acme', () => authz.can(founder, 'team:delete', { type: 'team', id: team.id }))).to.eq(true);
  });

  it('needs team:members.admit where a team is created to make a newcomer its owner', async () => {
    const creator = person('sub-team-creator');
    await grant(creator, 'team.member', { type: 'team', id: teamId });
    await grant(creator, 'team.founder', { type: 'team', id: teamId });
    const stranger = person('owner-stranger');

    await expect(inTenant('acme', () => teams.createTeam(creator, { slug: 'sub-founded', name: 'Sub', parentId: teamId, owner: refOf(stranger) }))).to.be.rejectedWith(AccessDenied);

    expect(await entersAcme(stranger)).to.eq(false);
  });

  it('takes back the tenant membership it gave when the team row cannot be written', async () => {
    const unlucky = person('unlucky-owner');
    const insert = Object.getOwnPropertyDescriptor(Team.prototype, 'insert');
    Object.defineProperty(Team.prototype, 'insert', { configurable: true, value: () => Promise.reject(new Error('insert failed')) });
    try {
      await expect(inTenant('acme', () => teams.createTeam(tenantAdmin, { slug: 'unlucky', name: 'Unlucky', owner: refOf(unlucky) }))).to.be.rejectedWith('insert failed');
    } finally {
      if (insert) Object.defineProperty(Team.prototype, 'insert', insert);
      else Reflect.deleteProperty(Team.prototype, 'insert');
    }

    expect(await entersAcme(unlucky)).to.eq(false);
  });

  it('leaves a command it cannot read to the validation of AuthzAdmin', async () => {
    const { authz } = await teamsStack();
    // Malformed on purpose: no scope. The precedent is the authz-rbac admin tests of invalid commands.
    const malformed = { kind: 'assignment.grant', subject: refOf(person('shapeless')), role: 'team.member' } as unknown as AuthzCommand;

    const [result] = await inTenant('acme', () => authz.admin().execute(SYSTEM, [malformed]));

    expect(result.ok ? undefined : result.error.code).to.eq('invalid_command');
  });
});
