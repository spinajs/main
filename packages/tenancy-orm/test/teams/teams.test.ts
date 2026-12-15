import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { GLOBAL } from '@spinajs/authz';
import { ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { TenantRequired } from '@spinajs/tenancy';
import type { TeamService } from '@spinajs/teams';

import { TENANT_ADMIN_ROLE, tenantResource } from '../../src/authz/index.js';
import { grant, person } from '../authz/support/stack.js';
import { inTenant } from '../support/scope.js';
import { teamService, teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('teams inside tenants', function () {
  this.timeout(60000);
  let teams: TeamService;
  const acmeAdmin = person('acme-admin');
  const globexAdmin = person('globex-admin');

  before(async () => {
    await teamsStack();
    teams = await teamService();
    await grant(acmeAdmin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    await grant(globexAdmin, TENANT_ADMIN_ROLE, tenantResource('globex'));
  });

  it('lets a tenant admin create a root team, which hangs under the tenant, with no global grant', async () => {
    const team = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'root-one', name: 'Root one' }));
    const { authz } = await teamsStack();

    expect(await authz.can(acmeAdmin, 'team:create', GLOBAL)).to.eq(false);
    const path = await inTenant('acme', async () => (await authz.ancestors?.({ type: 'team', id: team.id })) ?? []);
    expect(path.map((r) => `${r.type}:${r.id ?? ''}`)).to.include('tenant:acme');
  });

  it('keeps a slug unique per tenant', async () => {
    await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'sales', name: 'Sales' }));
    await inTenant('globex', () => teams.createTeam(globexAdmin, { slug: 'sales', name: 'Sales' }));
    await expect(inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'sales', name: 'Sales again' }))).to.be.rejectedWith(ResourceDuplicated);
  });

  it('neither shows nor moves under a team of another tenant', async () => {
    const acme = await inTenant('acme', () => teams.createTeam(acmeAdmin, { slug: 'ops', name: 'Ops' }));
    const globex = await inTenant('globex', () => teams.createTeam(globexAdmin, { slug: 'ops', name: 'Ops' }));

    await expect(inTenant('acme', () => teams.getTeam(acmeAdmin, globex.id))).to.be.rejectedWith(ResourceNotFound);
    await expect(inTenant('acme', () => teams.moveTeam(acmeAdmin, acme.id, globex.id))).to.be.rejectedWith(ResourceNotFound);
  });

  it('lists the teams of the current tenant only in teamsOf', async () => {
    const owner = person('owner');
    await grant(owner, TENANT_ADMIN_ROLE, tenantResource('acme'));
    await grant(owner, TENANT_ADMIN_ROLE, tenantResource('globex'));
    const mine = await inTenant('acme', () => teams.createTeam(owner, { slug: 'mine', name: 'Mine' }));
    await inTenant('globex', () => teams.createTeam(owner, { slug: 'mine', name: 'Mine' }));

    expect((await inTenant('acme', () => teams.teamsOf(owner))).teams.map((t) => t.id)).to.deep.eq([mine.id]);
  });

  it('needs a tenant scope', async () => {
    await expect(teams.createTeam(acmeAdmin, { slug: 'nowhere', name: 'Nowhere' })).to.be.rejectedWith(TenantRequired);
  });
});
