import 'mocha';
import { expect } from 'chai';

import { AuthzAdminFailure, GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { TENANT_MODEL } from '@spinajs/tenancy-orm';
import { TenantMembership } from '@spinajs/tenancy-orm/authz';
import '@spinajs/tenancy-http/admin';

import { as, grantAt, send, uniq } from '../support/client.js';

const ACME: ResourceRef = { type: 'tenant', id: 'acme' };

const ids = (body: unknown): unknown[] => (Array.isArray(body) ? body.map((t: unknown): unknown => (typeof t === 'object' && t !== null ? Reflect.get(t, 'id') : undefined)) : []);

// tenancy-http's admin routes in the full stack of this folder: root authz, tenancy-orm and its teams bridge.
describe('the tenant admin routes of tenancy-http', function () {
  this.timeout(60_000);
  let operator: string;
  let acmeAdmin: string;
  let acmeMember: string;

  before(async () => {
    operator = uniq('operator');
    acmeAdmin = uniq('acme-admin');
    acmeMember = uniq('acme-member');
    await grantAt(operator, 'test.operator', GLOBAL);
    await grantAt(acmeAdmin, 'tenant.admin', ACME);
    await grantAt(acmeMember, 'tenant.member', ACME);
  });

  it('lets a member read its own tenant, without the settings, and no other tenant', async () => {
    const own = await as(acmeMember).get('/tenants/acme');
    expect(own.status).to.eq(200);
    expect(own.body).to.include({ id: 'acme' });
    expect(own.body).to.not.have.property('settings');
    expect((await as(acmeMember).get('/tenants/globex')).status).to.eq(403);
    expect((await send('GET', '/tenants/acme')).status).to.eq(401);
  });

  it('shows the settings to who manages them at the tenant, and to a member who reads every tenant', async () => {
    expect((await as(acmeAdmin).get('/tenants/acme')).body).to.have.property('settings');
    const reader = uniq('reader');
    await grantAt(reader, 'test.tenant-reader', GLOBAL);
    await grantAt(reader, 'tenant.member', ACME);
    expect((await as(reader).get('/tenants/acme')).body).to.have.property('settings');
  });

  it('lets who reads every tenant read any one of them, with its settings, without being its member', async () => {
    const reader = uniq('global-reader');
    await grantAt(reader, 'test.tenant-reader', GLOBAL);
    const one = await as(reader).get('/tenants/acme');
    expect(one.status, JSON.stringify(one.body)).to.eq(200);
    expect(one.body).to.include({ id: 'acme' }).and.to.have.property('settings');
    expect((await as(operator).get('/tenants/acme')).status).to.eq(200);
    expect((await as(uniq('nobody')).get('/tenants/acme')).status).to.eq(403);
  });

  it('lets who reads one tenant read that tenant only, without its settings', async () => {
    const auditor = uniq('auditor');
    await grantAt(auditor, 'test.tenant-auditor', ACME);
    const one = await as(auditor).get('/tenants/acme');
    expect(one.status, JSON.stringify(one.body)).to.eq(200);
    expect(one.body).to.include({ id: 'acme' }).and.to.not.have.property('settings');
    expect((await as(auditor).get('/tenants/globex')).status).to.eq(403);
    expect((await as(auditor).get('/tenants')).status).to.eq(403);
  });

  it('refuses a tenant admin every platform route, also for its own tenant', async () => {
    const admin = as(acmeAdmin);
    expect((await admin.get('/tenants')).status).to.eq(403);
    expect((await admin.post('/tenants', { id: uniq('t') })).status).to.eq(403);
    expect((await admin.post('/tenants/acme/suspend', { reason: 'x' })).status).to.eq(403);
    expect((await admin.post('/tenants/acme/delete', { reason: 'x', confirm: 'acme' })).status).to.eq(403);
  });

  it('lets a tenant admin add and remove the members of its own tenant only', async () => {
    const admin = as(acmeAdmin);
    const x = uniq('x');
    expect((await admin.post('/tenants/globex/members', { type: 'user', id: x })).status).to.eq(403);
    expect((await admin.post('/tenants/acme/members', { type: 'user', id: x })).status).to.eq(201);
    expect((await as(x).get('/tenants/acme')).status).to.eq(200);
    expect((await admin.del(`/tenants/globex/members/user/${x}`)).status).to.eq(403);
    expect((await admin.del(`/tenants/acme/members/user/${x}`)).status).to.eq(200);
    expect((await as(x).get('/tenants/acme')).status).to.eq(403);
  });

  it('answers a member change the authz admin refuses with 403, not 500', async () => {
    const owner = uniq('owner');
    await grantAt(owner, 'tenant.owner', ACME);
    const res = await as(acmeAdmin).del(`/tenants/acme/members/user/${owner}`);
    expect(res.status, JSON.stringify(res.body)).to.eq(403);
    expect((await as(owner).get('/tenants/acme')).status).to.eq(200);
  });

  it('answers a member change an action hook refuses with 403, and one whose hook crashes with 500', async () => {
    const membership = await DI.resolve(TenantMembership);
    const change = async (code: string) => {
      const fail = () => Promise.reject(new AuthzAdminFailure(code, 'no changes today'));
      Object.assign(membership, { add: fail, remove: fail });
      try {
        return [await as(acmeAdmin).post('/tenants/acme/members', { type: 'user', id: 'x' }), await as(acmeAdmin).del('/tenants/acme/members/user/x')];
      } finally {
        Reflect.deleteProperty(membership, 'add');
        Reflect.deleteProperty(membership, 'remove');
      }
    };
    for (const [code, status] of Object.entries({ 'hook:frozen': 403, hook_error: 500 })) {
      for (const res of await change(code)) {
        expect(res.status, JSON.stringify(res.body)).to.eq(status);
        expect(res.body).to.deep.eq({ error: { code, message: 'no changes today' } });
      }
    }
  });

  it('answers a deletion or resumption of an active tenant with 409, and an unknown tenant with 404', async () => {
    const op = as(operator);
    expect((await op.post('/tenants/acme/delete', { reason: 'x', confirm: 'acme' })).status).to.eq(409);
    expect((await op.post('/tenants/acme/resume')).status).to.eq(409);
    expect((await op.post('/tenants/no-such-tenant/suspend', { reason: 'x' })).status).to.eq(404);
    expect((await as(acmeMember).get('/tenants/acme')).status).to.eq(200);
  });

  it('answers a lifecycle refusal of the state of the tenant with 409, a problem document like a duplicate id', async () => {
    const op = as(operator);
    const id = uniq('gone');
    expect((await op.post('/tenants', { id })).status).to.eq(201);
    await DI.resolve(TENANT_MODEL).update({ state: 'deleted' }).where('id', id);
    const res = await op.post('/tenants', { id });
    expect(res.status, JSON.stringify(res.body)).to.eq(409);
    expect(res.body).to.include({ status: 409, title: 'Tenant State Conflict' });
    expect(res.body).to.have.property('detail').that.includes('only a provisioning that did not finish');
  });

  it('drives a tenant created over HTTP through migrate, suspend and resume', async () => {
    const op = as(operator);
    const id = uniq('created');
    expect((await op.post('/tenants', { id })).status).to.eq(201);
    const migrated = await op.post(`/tenants/${id}/migrate`);
    expect(migrated.status, JSON.stringify(migrated.body)).to.eq(200);
    expect(migrated.body).to.include({ tenant: id, status: 'skipped' });
    const suspended = await op.post(`/tenants/${id}/suspend`, { reason: 'x' });
    expect(suspended.status, JSON.stringify(suspended.body)).to.eq(200);
    expect(suspended.body).to.include({ id, state: 'suspended' });
    const whileSuspended = await op.get(`/tenants/${id}`);
    expect(whileSuspended.status, JSON.stringify(whileSuspended.body)).to.eq(200);
    expect(whileSuspended.body).to.include({ id, state: 'suspended' });
    const resumed = await op.post(`/tenants/${id}/resume`);
    expect(resumed.status, JSON.stringify(resumed.body)).to.eq(200);
    expect(resumed.body).to.include({ id, state: 'active' });
    const afterResume = await op.get(`/tenants/${id}`);
    expect(afterResume.status, JSON.stringify(afterResume.body)).to.eq(200);
    expect(afterResume.body).to.include({ id, state: 'active' });
  });

  it('answers a body or query its schema refuses with 400, before the lifecycle runs', async () => {
    const op = as(operator);
    expect((await op.post('/tenants', { name: 'no id' })).status).to.eq(400);
    expect((await op.post('/tenants/acme/suspend', { reason: ' ' })).status).to.eq(400);
    expect((await op.post('/tenants/acme/delete', { reason: 'x', confirm: 'acme', keepExport: 'yes' })).status).to.eq(400);
    expect((await as(acmeAdmin).post('/tenants/acme/members', { type: 'user' })).status).to.eq(400);
    expect((await as(acmeAdmin).del('/tenants/acme/settings')).status).to.eq(400);
    expect((await as(acmeMember).get('/tenants/acme')).status).to.eq(200);
  });

  it('lists at most 100 tenants a page, from the id after', async () => {
    const prefix = uniq('page');
    const op = as(operator);
    for (let i = 0; i < 101; i++) {
      const created = await op.post('/tenants', { id: `${prefix}-${String(i).padStart(3, '0')}` });
      expect(created.status, JSON.stringify(created.body)).to.eq(201);
    }
    const page = await op.get(`/tenants?after=${prefix}&limit=100`);
    expect(page.status).to.eq(200);
    expect(ids(page.body)).to.have.length(100);
    expect(ids(page.body)[0]).to.eq(`${prefix}-000`);
    expect(ids((await op.get(`/tenants?after=${prefix}`)).body)).to.have.length(50);
    expect(ids((await op.get(`/tenants?after=${prefix}-098&limit=1`)).body)).to.deep.eq([`${prefix}-099`]);
  });

  it('refuses a limit of the tenant list that is not a whole number from 1 to 100', async () => {
    const answers = await Promise.all(['101', '500', '0', '-5', '1.5', 'all'].map(async (limit) => [limit, (await as(operator).get(`/tenants?limit=${limit}`)).status]));
    expect(answers).to.deep.eq([['101', 400], ['500', 400], ['0', 400], ['-5', 400], ['1.5', 400], ['all', 400]]);
  });
});
