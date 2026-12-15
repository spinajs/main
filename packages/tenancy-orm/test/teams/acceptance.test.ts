import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { tenantRecord } from '@spinajs/tenancy';
import { InvitationRefused } from '@spinajs/teams';
import type { InvitationService, TeamService } from '@spinajs/teams';

import { AuthzTenantAccess, TENANT_ADMIN_ROLE, tenantResource } from '../../src/authz/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { invitationService, teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('accepting an invitation of a tenant from outside every tenant', function () {
  this.timeout(60000);
  let teams: TeamService;
  let invitations: InvitationService;
  const tenantAdmin = person('acceptance-admin');

  before(async () => {
    await teamsStack();
    teams = await teamService();
    invitations = await invitationService();
    await grant(tenantAdmin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    await grant(tenantAdmin, TENANT_ADMIN_ROLE, tenantResource('initech'));
  });

  const invitationOf = async (tenant: string, slug: string): Promise<{ teamId: string; token: string }> => {
    const team = await inTenant(tenant, () => teams.createTeam(tenantAdmin, { slug, name: slug }));
    const { token } = await inTenant(tenant, () => invitations.create(tenantAdmin, { teamId: team.id, role: 'team.member' }));
    return { teamId: team.id, token };
  };
  const invitationOfAcme = (slug: string) => invitationOf('acme', slug);

  it('finds the invitation by its token and joins the team and its tenant', async () => {
    const { teamId, token } = await invitationOfAcme('welcome');
    const guest = person('guest');

    expect((await invitations.accept(guest, token)).teamId).to.eq(teamId);
    expect(await new AuthzTenantAccess().canEnter(guest, tenantRecord({ id: 'acme' }))).to.eq(true);
  });

  it('answers unknown for a token no tenant has, and for a token of acme inside globex', async () => {
    const { token } = await invitationOfAcme('elsewhere');
    await expect(invitations.accept(person('nobody'), 'x'.repeat(43))).to.be.rejectedWith(InvitationRefused);
    await expect(inTenant('globex', () => invitations.accept(person('lost'), token))).to.be.rejectedWith(InvitationRefused);
  });

  it('refuses an invitation of a tenant that is not active, and the newcomer joins nothing', async () => {
    // initech is suspended (TENANTS, Task 1); runInTenant asks no registry state, so the fixture can still write there.
    const { token } = await invitationOf('initech', 'suspended-welcome');
    const late = person('late');

    await expect(invitations.accept(late, token)).to.be.rejectedWith(InvitationRefused);
    expect(await new AuthzTenantAccess().canEnter(late, tenantRecord({ id: 'initech' }))).to.eq(false);
  });
});
