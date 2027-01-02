import 'mocha';
import { expect } from 'chai';
import { AuthzService, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import '@spinajs/authz-orm';
import '@spinajs/authz-rbac';
import { mergeConfig } from '@spinajs/configuration';
import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import '@spinajs/tenancy-http';
import { registerTenantModel } from '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm/authz';
import '@spinajs/tenancy-orm/custom-fields';
import { createTestApp } from '@spinajs/testing';
import shipped from '../../../tenancy-orm/lib/config/tenancy-authz.js';
import { CustomerMetadata, serverConfig } from '../fixture.js';
import { COLOR, HeaderPrincipalSource, IN_ORDER, ROUTES, WRITES, useServer } from '../server.js';

registerTenantModel(CustomerMetadata, { isolation: 'row', column: 'tenant_id' });

@Migration('default')
export class CfhTenantFixture_2027_01_05_03_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('cfx_customers_metadata', (t) => {
      t.string('tenant_id', 64);
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

const TENANTS = ['acme', 'globex'];
const READ = 'custom-fields.definition:read';
const WRITE = 'custom-fields.definition:write';

const at = (tenant: string): ResourceRef => ({ type: 'tenant', id: tenant });
const everywhere = (user: string): Assignment[] => TENANTS.map((tenant) => [user, 'tenant.member', at(tenant)]);

type Assignment = [user: string, role: string, scope: ResourceRef];

interface Access {
  /** What the configuration of the app adds to the shipped tenant roles. */
  readonly roles?: Record<string, { grants: string[] }>;
  readonly assignments: Assignment[];
  readonly middlewares?: string[];
}

/** An app whose tenants define fields of their own, with real roles and assignments. */
function useTenantServer({ roles = {}, assignments, middlewares = ['TenantMiddleware'] }: Access) {
  const app = {
    db: { StrictTableCheck: false, Aliases: { authz: 'sqlite', tenancy: 'sqlite' } },
    http: { routes: { middlewares } },
    intl: { defaultLocale: 'en' },
    tenancy: { tenants: TENANTS.map((id) => ({ id, state: 'active' })), http: { resolvers: ['header'] } },
    authz: {
      models: ['RbacModel'],
      permissions: { 'authz:assignments.manage': { types: ['authz', 'tenant'] } },
      rbac: {
        stores: { roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'] },
        roles: { ...roles, 'fields.admin': { grants: [READ, WRITE] } },
      },
      admin: { backend: 'DbAuthzAdminBackend', guard: { service: 'DefaultAdminGuard', preventSelfLockout: false, preventLastPrivilegedRemoval: false } },
    },
  };
  // The merges of a real start: the package config files among themselves, then the files of the app.
  const config = () => mergeConfig(mergeConfig<Record<string, unknown>>({ ...serverConfig() }, shipped, 'concat'), app, 'replace');
  const boot = () => createTestApp({ config: config(), register: (container) => container.register(HeaderPrincipalSource).as(PrincipalSource) });
  return useServer(boot, async (app) => {
    const authz = await app.resolve(AuthzService);
    for (const [id, role, scope] of assignments) await authz.admin().assign(SYSTEM, { subject: { type: 'user', id }, role, scope });
  });
}

type Call = ReturnType<typeof useServer>['call'];
const as = (user: string, tenant: string) => ({ 'x-user': user, 'x-tenant': tenant });

async function expectAll(call: Call, user: string, tenant: string): Promise<void> {
  for (const [method, path, body] of IN_ORDER) expect(await call(method, path, body, as(user, tenant)), `${method} in ${tenant}`).to.have.property('status', 200);
}

/** 403 for `routes`, and the field that `admin` defined there stays as it was. */
async function expectRefused(call: Call, routes: typeof ROUTES, user: string, tenant: string): Promise<void> {
  await call('POST', 'cfx_customers', COLOR, as('admin', tenant));
  const before = await call('GET', 'cfx_customers', undefined, as('admin', tenant));
  expect(before.body).to.have.length(1);
  for (const [method, path, body] of routes) {
    const refused = await call(method, path, body, as(user, tenant));
    expect(refused, `${method} in ${tenant}`).to.have.property('status', 403);
    expect(refused.body).to.have.property('permission', method === 'GET' ? READ : WRITE);
  }
  expect(await call('GET', 'cfx_customers', undefined, as('admin', tenant))).to.deep.eq(before);
}

const ADMIN: Assignment = ['admin', 'fields.admin', GLOBAL];

describe('custom field definitions that each tenant has for itself', function () {
  this.timeout(60000);

  const { call } = useTenantServer({
    assignments: [ADMIN, ...everywhere('admin'), ['ann', 'fields.admin', at('acme')], ...everywhere('ann')],
  });

  it('lets a role that is held at one tenant use every route in that tenant', async () => {
    await expectAll(call, 'ann', 'acme');
  });

  it('refuses every route in another tenant to that role', async () => {
    await expectRefused(call, ROUTES, 'ann', 'globex');
  });

  for (const tenant of TENANTS) {
    it(`lets a role that is held globally use every route in ${tenant}`, async () => {
      await expectAll(call, 'admin', tenant);
    });
  }
});

describe('custom field definitions with the permissions in the roles of a tenant', function () {
  this.timeout(60000);

  const { call } = useTenantServer({
    roles: { 'tenant.admin': { grants: [WRITE] }, 'tenant.member': { grants: [READ] } },
    assignments: [ADMIN, ...everywhere('admin'), ['ann', 'tenant.admin', at('acme')], ['ann', 'tenant.member', at('globex')]],
  });

  it('are managed by an admin of the tenant and read by its members', async () => {
    await expectAll(call, 'ann', 'acme');
    await expectRefused(call, WRITES, 'ann', 'globex');
    expect(await call('GET', 'cfx_customers', undefined, as('ann', 'globex'))).to.have.property('status', 200);
  });
});

describe('custom field definitions of a request without a tenant', function () {
  this.timeout(60000);

  const { call } = useTenantServer({
    assignments: [['ann', 'fields.admin', at('acme')]],
    middlewares: [],
  });

  it('are refused to a role that is held at one tenant', async () => {
    for (const [method, path, body] of ROUTES) {
      const refused = await call(method, path, body, as('ann', 'acme'));
      expect(refused, method).to.have.property('status', 403);
      expect(refused.body, method).to.have.property('permission');
    }
  });
});
