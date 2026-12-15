import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { TenantRequired } from '@spinajs/tenancy';
import { Group, Team, TeamInvitation, TeamInvitationUse, TeamRootScope } from '@spinajs/teams';

import tenancyTeams from '../../src/config/tenancy-teams.js';
import { TenantModels } from '../../src/index.js';
import { TEAMS_IN_TENANTS, TenantTeamRootScope } from '../../src/teams/index.js';
import { inTenant } from '../support/scope.js';

describe('the teams bridge', () => {
  it('makes the four team models tenant models on tenant_id', () => {
    for (const model of [Team, Group, TeamInvitation, TeamInvitationUse]) expect(DI.resolve(TenantModels).of(model)?.column, model.name).to.eq('tenant_id');
  });

  it('hangs root teams under the current tenant, and needs one', async () => {
    const scope = new TenantTeamRootScope();
    expect(scope.tenancy).to.eq(true);
    expect(await inTenant('acme', async () => scope.root())).to.deep.eq({ type: 'tenant', id: 'acme' });
    expect(() => scope.root()).to.throw(TenantRequired);
  });

  it('is the root scope teams resolves', () => {
    expect(DI.resolve(TeamRootScope)).to.be.instanceOf(TenantTeamRootScope);
  });

  it('lets tenant.admin create root teams at its tenant, and team and tenant admins bring people in', () => {
    expect(TEAMS_IN_TENANTS.authz.permissions['team:create'].types).to.deep.eq(['tenant']);
    expect(TEAMS_IN_TENANTS.authz.permissions['team:members.admit'].types).to.deep.eq(['team', 'tenant']);
    expect(TEAMS_IN_TENANTS.authz.rbac.roles['tenant.admin'].grants).to.deep.eq(['team:create', 'team:members.admit']);
    expect(TEAMS_IN_TENANTS.authz.rbac.roles['team.admin'].grants).to.deep.eq(['team:members.admit']);
  });

  it('loads those grants from its package config file when @spinajs/teams is installed', async () => {
    expect(await tenancyTeams.onConfigLoad?.({})).to.deep.eq(TEAMS_IN_TENANTS);
  });
});
