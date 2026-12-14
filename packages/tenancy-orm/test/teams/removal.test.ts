import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessDenied, AuthzAdminFailure } from '@spinajs/authz';
import type { Principal, PrincipalRef } from '@spinajs/authz';
import { tenantRecord } from '@spinajs/tenancy';
import type { GroupService, TeamService } from '@spinajs/teams';

import { AuthzTenantAccess, TENANT_ADMIN_ROLE, TENANT_OWNER_ROLE, tenantResource } from '../../src/authz/index.js';
import { holdsDirectly, removeTenantMember } from '../../src/teams/index.js';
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

  it('lets the admin guard judge the tenant roles: a tenant admin cannot remove the tenant owner', async () => {
    const owner = person('acme-owner');
    await grant(owner, TENANT_OWNER_ROLE, tenantResource('acme'));
    const team = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'kept-by-owner', name: 'Kept' }));
    await inTenant('acme', () => teams.addTeamMember(acmeAdmin, team.id, refOf(owner)));

    const refused = await inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(owner))).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(refused).to.be.instanceOf(AuthzAdminFailure);
    // escalation (the owner ranks above the admin) or last_holder (keepHolders), whichever the guard meets first.
    expect(refused instanceof AuthzAdminFailure ? refused.code : undefined).to.be.oneOf(['escalation', 'last_holder']);
    expect(await new AuthzTenantAccess().canEnter(owner, tenantRecord({ id: 'acme' }))).to.eq(true);
    // Nothing is revoked when the guard refuses: the team role, revoked after the tenant roles, is still there.
    const { authz } = await teamsStack();
    expect(await inTenant('acme', () => authz.can(owner, 'team:read', { type: 'team', id: team.id }))).to.eq(true);
  });

  it('revokes more team and group roles than one batch holds, in several batches', async () => {
    // The teams stack sets authz.admin.maxBatch to 8; five teams and five groups make ten revocations.
    const busy = person('busy');
    const teamIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const team = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: `busy-${i}`, name: `Busy ${i}` }));
      const group = await inTenant('acme', () => groups.createGroup(acmeAdmin, team.id, { slug: `busy-crew-${i}`, name: 'Crew' }));
      await inTenant('acme', () => teams.addTeamMember(acmeAdmin, team.id, refOf(busy)));
      await inTenant('acme', () => groups.addGroupMember(acmeAdmin, group.id, refOf(busy)));
      teamIds.push(team.id);
    }

    const report = await inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(busy)));

    expect(report.scopes).to.have.length(11);
    const { authz } = await teamsStack();
    for (const id of teamIds) expect(await inTenant('acme', () => authz.can(busy, 'team:read', { type: 'team', id }))).to.eq(false);
  });

  it('refuses to remove the owner of a team: the ownership is transferred first', async () => {
    const creator = person('team-creator');
    await grant(creator, TENANT_ADMIN_ROLE, tenantResource('acme'));
    const team = await inTenant('acme', () => teams.createTeam(creator, { slug: 'owned', name: 'Owned' }));

    await expect(inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(creator)))).to.be.rejectedWith(AuthzAdminFailure, /transfer/);

    const { authz } = await teamsStack();
    expect(await inTenant('acme', () => authz.can(creator, 'team:read', { type: 'team', id: team.id }))).to.eq(true);
    expect(await new AuthzTenantAccess().canEnter(creator, tenantRecord({ id: 'acme' }))).to.eq(true);
  });

  it('keeps a tenant owner when two owners remove each other at once', async () => {
    const one = person('owner-one');
    const two = person('owner-two');
    await grant(one, TENANT_OWNER_ROLE, tenantResource('globex'));
    await grant(two, TENANT_OWNER_ROLE, tenantResource('globex'));

    const settled = await Promise.allSettled([inTenant('globex', () => removeTenantMember(one, refOf(two))), inTenant('globex', () => removeTenantMember(two, refOf(one)))]);

    const reasons = settled.flatMap((r): unknown[] => (r.status === 'rejected' ? [r.reason as unknown] : []));
    expect(reasons).to.have.length(1);
    // The batch that runs second sees its actor already removed (escalation) or the other owner as the last (last_holder).
    expect(reasons[0] instanceof AuthzAdminFailure ? reasons[0].code : reasons[0]).to.be.oneOf(['escalation', 'last_holder']);
    const owners = await Promise.all([one, two].map((p) => holdsDirectly(refOf(p), TENANT_OWNER_ROLE, tenantResource('globex'))));
    expect(owners.filter(Boolean)).to.have.length(1);
  });

  it('names the way out for the owner of a team in its deletion grace', async () => {
    const creator = person('deleted-team-creator');
    await grant(creator, TENANT_ADMIN_ROLE, tenantResource('acme'));
    const team = await inTenant('acme', () => teams.createTeam(creator, { slug: 'going', name: 'Going' }));
    await inTenant('acme', () => teams.deleteTeam(creator, team.id));

    await expect(inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(creator)))).to.be.rejectedWith(AuthzAdminFailure, /restore or purge/);
  });

  it('does nothing for a principal that holds nothing in the tenant', async () => {
    const report = await inTenant('acme', () => removeTenantMember(acmeAdmin, refOf(person('ghost'))));
    expect(report).to.deep.eq({ tenant: 'acme', scopes: [], sets: [] });
  });
});
