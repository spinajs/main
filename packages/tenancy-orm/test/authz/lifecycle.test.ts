import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { AuthzContributor, ROOT_DOMAIN, SYSTEM, currentPrincipal, runWithPrincipal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { TenantDataPart } from '@spinajs/tenancy';

import { TENANT_MEMBER_ROLE, TenantAuthzPart, tenancyAuthz, tenantResource } from '../../src/authz/index.js';
import { TenantSystemScope } from '../../src/index.js';
import { everywhere, inTenant } from '../support/scope.js';
import { authzStack, grant, person } from './support/stack.js';
import { Contract } from './support/models.js';

// Declared in the stack's APP_AUTHZ: tenant.member is held only at a tenant.
const CONTRACT_READER = 'contract.reader';
const deleting = (id: string) => ({ tenant: { id, slug: id, name: id, state: 'deleting' as const, domains: [], settings: {} }, keep: [] });

describe('authz in the deletion of a tenant', function () {
  this.timeout(60000);

  before(async () => {
    await authzStack();
  });

  it('forgets everything held at the tenant, and nothing of another one', async () => {
    const member = person('member');
    await grant(member, TENANT_MEMBER_ROLE, tenantResource('initech'));
    await grant(member, TENANT_MEMBER_ROLE, tenantResource('acme'));
    const authz = await tenancyAuthz();

    await inTenant('initech', () => new TenantAuthzPart().purge(deleting('initech')));

    expect(await authz.can(member, 'tenant:enter', tenantResource('initech'))).to.eq(false);
    expect(await authz.can(member, 'tenant:enter', tenantResource('acme'))).to.eq(true);
  });

  it("forgets what authz holds at the tenant's resources, so a row of another tenant with the same key inherits nothing (BET7-H-F19)", async () => {
    const reader = person('reader');
    const contract = { type: 'contract', id: '4201' };
    const kept = { type: 'contract', id: '4202' };
    await inTenant('initech', () => runWithPrincipal(SYSTEM, () => Contract.insert({ Id: 4201, title: 'initech contract' })));
    await inTenant('acme', () => runWithPrincipal(SYSTEM, () => Contract.insert({ Id: 4202, title: 'acme contract' })));
    await grant(reader, CONTRACT_READER, contract);
    await grant(reader, CONTRACT_READER, kept);
    const authz = await tenancyAuthz();
    // A contract's ancestors are read through its tenant model, so a check on a row runs inside a tenant.
    expect(await inTenant('initech', () => authz.can(reader, 'contract:read', contract))).to.eq(true);

    await inTenant('initech', () => new TenantAuthzPart().purge(deleting('initech')));
    // Removed past the ancestor observer, as when its cleanup after the commit failed: only the part forgot the node.
    const driver = (await authzStack()).orm.Connections.get('sqlite');
    if (driver === undefined) throw new Error('the authz stack has no sqlite connection');
    await everywhere(() => driver.del().from('contract').where('Id', 4201));
    // the key is assigned, so another tenant's row may take it
    await inTenant('acme', () => runWithPrincipal(SYSTEM, () => Contract.insert({ Id: 4201, title: 'acme contract' })));

    expect(await inTenant('acme', () => authz.can(reader, 'contract:read', contract))).to.eq(false);
    expect(await inTenant('acme', () => authz.can(reader, 'contract:read', kept))).to.eq(true);
  });

  it('forgets every row of a tenant that holds more rows than one batch', async () => {
    const cfg = DI.get(Configuration);
    if (cfg === null || cfg === undefined) throw new Error('the authz stack has no configuration');
    cfg.set(['authz', 'admin', 'maxBatch'], 2);
    try {
      const reader = person('batch-reader');
      const ids = [5101, 5102, 5103, 5104, 5105];
      for (const id of ids) {
        await inTenant('initech', () => runWithPrincipal(SYSTEM, () => Contract.insert({ Id: id, title: `initech ${id}` })));
        await grant(reader, CONTRACT_READER, { type: 'contract', id: String(id) });
      }

      await inTenant('initech', () => new TenantAuthzPart().purge(deleting('initech')));
      const driver = (await authzStack()).orm.Connections.get('sqlite');
      if (driver === undefined) throw new Error('the authz stack has no sqlite connection');
      await everywhere(() => driver.del().from('contract').whereIn('Id', ids));

      const authz = await tenancyAuthz();
      for (const id of ids) {
        await inTenant('acme', () => runWithPrincipal(SYSTEM, () => Contract.insert({ Id: id, title: `acme ${id}` })));
        expect(await inTenant('acme', () => authz.can(reader, 'contract:read', { type: 'contract', id: String(id) })), `contract ${id}`).to.eq(false);
      }
    } finally {
      cfg.set(['authz', 'admin', 'maxBatch'], 100);
    }
  });

  it('refuses a tenant that is not deleting, or another scope', async () => {
    const active = { ...deleting('acme'), tenant: { ...deleting('acme').tenant, state: 'active' as const } };
    const refused: unknown = await inTenant('acme', () => new TenantAuthzPart().purge(active)).catch((err: unknown) => err);
    expect(refused instanceof Error ? refused.message : '').to.include('only while it is deleting');
    const elsewhere: unknown = await inTenant('acme', () => new TenantAuthzPart().purge(deleting('initech'))).catch((err: unknown) => err);
    expect(elsewhere instanceof Error ? elsewhere.message : '').to.include('only while it is deleting');
  });

  it('warns at the authz boot when the admin backend forgets a deleted row only after the commit (TL-DRAIN-WINDOW)', async () => {
    const cfg = DI.get(Configuration);
    if (cfg === null || cfg === undefined) throw new Error('the authz stack has no configuration');
    const contributors = await DI.resolve(Array.ofType(AuthzContributor));
    const warned = sinon.stub(Log.prototype, 'warnOnce').returns(true);
    const boot = async (): Promise<string[]> => {
      warned.resetHistory();
      for (const contributor of contributors) await contributor.contribute(ROOT_DOMAIN);
      return warned.getCalls().map((call) => call.args.map(String).join(' '));
    };
    try {
      expect(await boot(), 'DbAuthzAdminBackend forgets in the delete transaction').to.deep.eq([]);
      for (const backend of [undefined, 'MemoryAuthzAdminBackend', 'CustomAuthzAdminBackend']) {
        cfg.set(['authz', 'admin', 'backend'], backend);
        const warnings = await boot();
        expect(warnings, String(backend)).to.have.length(1);
        expect(warnings[0]).to.include('authz.admin.backend').and.to.include('DbAuthzAdminBackend').and.to.include('part:authz');
      }
    } finally {
      cfg.set(['authz', 'admin', 'backend'], 'DbAuthzAdminBackend');
      warned.restore();
    }
  });

  it('registers the part and runs the lifecycle steps as SYSTEM', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    expect(Array.isArray(parts) && parts.some((p) => p instanceof TenantAuthzPart)).to.eq(true);
    const scope = await DI.resolve(TenantSystemScope);
    expect(await scope.run(async () => currentPrincipal() === SYSTEM)).to.eq(true);
  });
});
