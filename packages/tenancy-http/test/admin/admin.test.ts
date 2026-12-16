import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { accessDescriptorOf, extractorType } from '@spinajs/authz-http';
import { Conflict } from '@spinajs/http';
import { InvalidArgument, ResourceNotFound } from '@spinajs/exceptions';
import type { Principal, PrincipalRef } from '@spinajs/principal';
import type { TenantRecord } from '@spinajs/tenancy';
import { TenantMembership } from '@spinajs/tenancy-orm/authz';
import { TenantDomainService, TenantLifecycle, TenantSettingsService, TenantStateConflict as LifecycleStateConflict } from '@spinajs/tenancy-orm';
import type { ExportReport, MigrationReport, TenantProvisionInput } from '@spinajs/tenancy-orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { DataValidator } from '@spinajs/validation';

import { AddTenantMemberBody, CreateTenantBody, DeleteTenantBody, ExportTenantBody, SetTenantDomainsBody, SetTenantSettingBody, SuspendTenantBody, TenantAdminService, TenantStateConflict, TenantsAdmin } from '../../src/admin/index.js';
import { SILENT_LOGGER, seedTenants } from '../support/source.js';

// A mocha process of its own (.mocharc.admin.json): importing the admin subpath registers TenantsAdmin and tenancy-orm's
// authz services in every app the process boots.
chai.use(chaiAsPromised);
const expect = chai.expect;

const calls: unknown[][] = [];
const record = (id: string): TenantRecord => ({ id, slug: id, name: id, state: 'active', domains: [], settings: {} });

// Set, every lifecycle call refuses as tenancy-orm does for a tenant in the wrong state.
let refusing = false;
const refuse = (): void => {
  if (refusing) throw new LifecycleStateConflict('tenancy-orm: tenant "acme" is deleted');
};

class StubLifecycle extends TenantLifecycle {
  public provision(input: TenantProvisionInput): Promise<TenantRecord> {
    refuse();
    calls.push(['provision', input]);
    return Promise.resolve(record(input.id));
  }

  public suspend(id: string, reason: string): Promise<void> {
    refuse();
    calls.push(['suspend', id, reason]);
    return Promise.resolve();
  }

  public resume(id: string): Promise<void> {
    refuse();
    calls.push(['resume', id]);
    return Promise.resolve();
  }

  public migrate(id: string): Promise<MigrationReport> {
    refuse();
    return Promise.resolve({ tenant: id, status: 'skipped', executed: [] });
  }

  public export(id: string, target: { fs: string; path: string }): Promise<ExportReport> {
    refuse();
    calls.push(['export', id, target]);
    return Promise.resolve({ tenant: id, target, models: [], parts: [], at: '2026-12-01T00:00:00.000Z' });
  }

  public delete(id: string, options: { reason: string; keepExport?: boolean }): Promise<void> {
    refuse();
    calls.push(['delete', id, options]);
    return Promise.resolve();
  }
}

class StubDomains extends TenantDomainService {
  public override set(id: string): Promise<TenantRecord> {
    refuse();
    return Promise.resolve(record(id));
  }
}

class StubSettings extends TenantSettingsService {
  public override set(id: string): Promise<TenantRecord> {
    refuse();
    return Promise.resolve(record(id));
  }

  public override unset(id: string): Promise<TenantRecord> {
    refuse();
    return Promise.resolve(record(id));
  }
}

class StubMembership extends TenantMembership {
  public override add(actor: Principal, tenant: string, member: PrincipalRef): Promise<void> {
    calls.push(['add', actor.id, tenant, member]);
    return Promise.resolve();
  }

  public override remove(actor: Principal, tenant: string, member: PrincipalRef): Promise<void> {
    calls.push(['remove', actor.id, tenant, member]);
    return Promise.resolve();
  }
}

const operator: Principal = { type: 'user', id: 'op', authenticated: true, source: 'test', attributes: {} };

describe('the tenant admin routes', function () {
  this.timeout(30000);
  let app: TestApp;
  let service: TenantAdminService;

  before(async () => {
    app = await createTestApp({
      bootstrap: false,
      config: { logger: SILENT_LOGGER, tenancy: { registry: 'MemoryTenantRegistry' } },
      register: (c) => {
        c.register(StubLifecycle).as(TenantLifecycle);
        c.register(StubMembership).as(TenantMembership);
        c.register(StubDomains).as(TenantDomainService);
        c.register(StubSettings).as(TenantSettingsService);
      },
    });
    service = await app.resolve(TenantAdminService);
    // suspend and resume answer the tenant as the registry reads it after the change
    await seedTenants();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it('guards every route with its permission, at $global for a platform action and at the tenant of the path for an action inside it', () => {
    const access = accessDescriptorOf(TenantsAdmin)?.Access;
    // `at` is the type of the resource the check runs on. No route may leave it out: a check without a resource is
    // type-level and passes for a role held at any one tenant.
    const rule = (method: string) => ({ permissions: access?.get(method)?.permissions, at: extractorType(access?.get(method)?.options.resource) });
    const methods = ['list', 'get', 'create', 'suspend', 'resume', 'migrate', 'export', 'remove', 'setDomains', 'setSetting', 'unsetSetting', 'addMember', 'removeMember'];
    expect([...(access?.keys() ?? [])]).to.have.members(methods);
    for (const method of methods) {
      expect(rule(method).at, method).to.be.oneOf(['$global', 'tenant']);
    }
    expect(rule('list')).to.deep.eq({ permissions: ['tenant:read'], at: '$global' });
    expect(rule('get')).to.deep.eq({ permissions: ['tenant:enter'], at: 'tenant' });
    expect(rule('create')).to.deep.eq({ permissions: ['tenant:create'], at: '$global' });
    expect(rule('suspend')).to.deep.eq({ permissions: ['tenant:suspend'], at: '$global' });
    expect(rule('resume')).to.deep.eq({ permissions: ['tenant:resume'], at: '$global' });
    expect(rule('migrate')).to.deep.eq({ permissions: ['tenant:migrate'], at: '$global' });
    expect(rule('export')).to.deep.eq({ permissions: ['tenant:export'], at: '$global' });
    expect(rule('remove')).to.deep.eq({ permissions: ['tenant:delete'], at: '$global' });
    expect(rule('setDomains')).to.deep.eq({ permissions: ['tenant:settings.manage'], at: '$global' });
    expect(rule('setSetting')).to.deep.eq({ permissions: ['tenant:settings.manage'], at: 'tenant' });
    expect(rule('unsetSetting')).to.deep.eq({ permissions: ['tenant:settings.manage'], at: 'tenant' });
    expect(rule('addMember')).to.deep.eq({ permissions: ['tenant:members.add'], at: 'tenant' });
    expect(rule('removeMember')).to.deep.eq({ permissions: ['tenant:members.remove'], at: 'tenant' });
  });

  it('checks a route inside a tenant at the tenant its path names', () => {
    const access = accessDescriptorOf(TenantsAdmin)?.Access;
    for (const method of ['get', 'setSetting', 'unsetSetting', 'addMember', 'removeMember']) {
      const resource = access?.get(method)?.options.resource;
      expect(typeof resource === 'function' ? resource({ params: { tenant: 'globex' } } as never) : undefined, method).to.deep.eq({ type: 'tenant', id: 'globex' });
    }
  });

  it('hands the lifecycle what the body says, and refuses a deletion the body does not confirm', async () => {
    await service.create({ id: 'acme', name: 'Acme', domains: ['acme.example'] });
    expect((await service.suspend('acme', { reason: 'unpaid' })).id).to.eq('acme');
    await service.export('acme', { fs: 'exports', path: 'acme' });
    await service.delete('frozen', { reason: 'gone', confirm: 'frozen', keepExport: true });
    await service.delete('frozen', { reason: 'gone', confirm: 'frozen' });
    expect(calls).to.deep.eq([
      ['provision', { id: 'acme', slug: 'acme', name: 'Acme', domains: ['acme.example'] }],
      ['suspend', 'acme', 'unpaid'],
      ['export', 'acme', { fs: 'exports', path: 'acme' }],
      ['delete', 'frozen', { reason: 'gone', keepExport: true }],
      ['delete', 'frozen', { reason: 'gone', keepExport: false }],
    ]);

    calls.length = 0;
    await expect(service.delete('acme', { reason: 'gone', confirm: 'globex' })).to.be.rejectedWith(InvalidArgument, 'confirm the deletion with "confirm": "acme"');
    // Only a suspended tenant is deleted or resumed; an unknown one is not found.
    await expect(service.delete('acme', { reason: 'gone', confirm: 'acme' })).to.be.rejectedWith(TenantStateConflict, 'tenant "acme" is active, not suspended');
    await expect(service.resume('acme')).to.be.rejectedWith(TenantStateConflict);
    for (const run of [() => service.suspend('nope', { reason: 'x' }), () => service.resume('nope'), () => service.migrate('nope'), () => service.export('nope', { fs: 'f', path: 'p' }), () => service.delete('nope', { reason: 'x', confirm: 'nope' })]) {
      await expect(run()).to.be.rejectedWith(ResourceNotFound);
    }
    expect(calls).to.deep.eq([]);
  });

  it('answers a lifecycle refusal of the state of the tenant with 409 on every route that changes the tenant', async () => {
    const admin = await app.resolve(TenantsAdmin);
    const routes: Record<string, () => Promise<unknown>> = {
      create: () => admin.create({ id: 'acme' }),
      suspend: () => admin.suspend('acme', { reason: 'x' }),
      resume: () => admin.resume('frozen'),
      migrate: () => admin.migrate('acme'),
      export: () => admin.export('acme', { fs: 'exports', path: 'acme' }),
      remove: () => admin.remove('frozen', { reason: 'x', confirm: 'frozen' }),
      setDomains: () => admin.setDomains('acme', { domains: [] }),
      setSetting: () => admin.setSetting('acme', { path: 'theme', value: 'dark' }),
      unsetSetting: () => admin.unsetSetting('acme', 'theme'),
    };
    refusing = true;
    try {
      for (const [route, run] of Object.entries(routes)) {
        expect(await run().catch((e: unknown) => e), route).to.be.instanceOf(Conflict);
      }
    } finally {
      refusing = false;
    }
    expect(TenantStateConflict, 'the class tenancy-http exports is the one tenancy-orm throws').to.eq(LifecycleStateConflict);
  });

  it('accepts a body only as its schema describes it', async () => {
    const validator = await app.resolve(DataValidator);
    const valid = (type: object, data: object) => validator.tryValidate(validator.extractSchema(type), data)[0];

    expect(valid(CreateTenantBody, { id: 'acme', slug: 'acme', name: 'Acme', domains: ['acme.example'], settings: { shop: {} } })).to.eq(true);
    expect(valid(CreateTenantBody, { name: 'x' }), 'no id').to.eq(false);
    expect(valid(CreateTenantBody, { id: ' ' }), 'blank id').to.eq(false);
    expect(valid(CreateTenantBody, { id: 'acme', domains: 'acme.example' }), 'domains not a list').to.eq(false);
    expect(valid(CreateTenantBody, { id: 'acme', settings: [] }), 'settings not an object').to.eq(false);
    expect(valid(CreateTenantBody, { id: 'acme', owner: 'u1' }), 'unknown field').to.eq(false);

    expect(valid(SuspendTenantBody, { reason: 'unpaid' })).to.eq(true);
    expect(valid(SuspendTenantBody, {})).to.eq(false);
    expect(valid(ExportTenantBody, { fs: 'exports', path: 'acme' })).to.eq(true);
    expect(valid(ExportTenantBody, { fs: 'exports' })).to.eq(false);

    expect(valid(DeleteTenantBody, { reason: 'gone', confirm: 'acme', keepExport: true })).to.eq(true);
    expect(valid(DeleteTenantBody, { reason: 'gone' }), 'no confirm').to.eq(false);
    expect(valid(DeleteTenantBody, { confirm: 'acme' }), 'no reason').to.eq(false);
    expect(valid(DeleteTenantBody, { reason: 'gone', confirm: 'acme', keepExport: 'yes' }), 'keepExport not a boolean').to.eq(false);
    expect(valid(DeleteTenantBody, { reason: 'gone', confirm: 'acme', leaveBridges: ['x'] }), 'no leaveBridges over HTTP').to.eq(false);

    expect(valid(SetTenantDomainsBody, { domains: [] })).to.eq(true);
    expect(valid(SetTenantDomainsBody, {})).to.eq(false);
    expect(valid(SetTenantSettingBody, { path: 'shop.currency', value: null })).to.eq(true);
    expect(valid(SetTenantSettingBody, { path: 'shop.currency' }), 'no value').to.eq(false);
    expect(valid(AddTenantMemberBody, { type: 'user', id: 'u7' })).to.eq(true);
    expect(valid(AddTenantMemberBody, { type: 'user' })).to.eq(false);
  });

  it('adds and removes members as the caller', async () => {
    await service.addMember(operator, 'acme', { type: 'user', id: 'u7' });
    await service.removeMember(operator, 'acme', 'user', 'u7');
    expect(calls).to.deep.eq([
      ['add', 'op', 'acme', { type: 'user', id: 'u7' }],
      ['remove', 'op', 'acme', { type: 'user', id: 'u7' }],
    ]);
  });
});
