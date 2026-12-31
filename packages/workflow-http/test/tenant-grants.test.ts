import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { GLOBAL } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import { MemoryAssignmentStore, MemoryRoleStore, RbacModel } from '@spinajs/authz-rbac';
import type { Assignment, RoleDef } from '@spinajs/authz-rbac';
import { userPrincipal } from '@spinajs/authz-testing';
import { BaseController, BasePath } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { MemoryTenantRegistry, tenantRegistry } from '@spinajs/tenancy';
import '@spinajs/tenancy/workflow';
import { AllTenants } from '@spinajs/tenancy-http';
import { Workflow, WorkflowDefinition, WorkflowEventModel, WorkflowInstanceModel } from '@spinajs/workflow';

import { WORKFLOW_MANAGE, WORKFLOW_READ, WORKFLOW_READ_PAYLOAD, WORKFLOW_SIGNAL, WorkflowInstancesController } from '../src/index.js';
import { bootRealHttp, req, stopHttp } from './common.js';

const ACME: ResourceRef = { type: 'tenant', id: 'acme' };

@Workflow('http-tenant-order')
export class TenantOrderWorkflow extends WorkflowDefinition {
  public run(): Promise<unknown> {
    return Promise.resolve(null);
  }
}

@AllTenants('operators of every tenant')
@BasePath('every/instances')
class EveryTenantInstancesController extends WorkflowInstancesController {}

/** Every user is a member of both tenants; `x-test-ceiling` limits the credential to one of them, as a scoped token does. */
class UserSource extends PrincipalSource {
  public readonly name = 'workflow-test-tenant-user';
  public readonly order = 1;

  public authenticate(r: Request): Promise<Principal | null> {
    const user = r.headers['x-test-user'];
    if (typeof user !== 'string' || user === '') return Promise.resolve(null);
    const tenant = r.headers['x-test-ceiling'];
    const ceiling = typeof tenant === 'string' ? { ceiling: { resources: [{ type: 'tenant', id: tenant }] } } : {};
    return Promise.resolve(userPrincipal(user, { attributes: { tenants: ['acme', 'globex'] }, ...ceiling }));
  }
}

const operator: RoleDef = { name: 'operator', extends: [], grants: [WORKFLOW_READ, WORKFLOW_READ_PAYLOAD, WORKFLOW_SIGNAL, WORKFLOW_MANAGE].map((permission) => ({ permission })), assignable: true, source: 'test' };
const held = (user: string, scope: ResourceRef): Assignment => ({ id: user, subject: { type: 'user', id: user }, role: 'operator', scope, source: 'test' });

type Headers = Record<string, string>;
const as = (user: string, tenant: string, extra: Headers = {}): Headers => ({ Accept: 'application/json', Connection: 'close', 'x-test-user': user, 'x-tenant': tenant, ...extra });

const instance = (id: string, tenant: string | null, status: 'waiting' | 'failed') =>
  WorkflowInstanceModel.create({
    Id: id,
    Workflow: 'http-tenant-order',
    Version: 1,
    Status: status,
    Reason: null,
    Input: null,
    Result: null,
    Error: null,
    WakeAt: null,
    WaitingFor: null,
    Attempt: 0,
    ClaimedBy: null,
    ClaimedUntil: null,
    ClaimEpoch: 0,
    CancelRequested: false,
    CreatedAt: 1,
    UpdatedAt: 1,
    FinishedAt: null,
    TraceParent: null,
    Tenant: tenant,
  });

describe('workflow-http: grants held in one tenant', function () {
  this.timeout(60000);

  before(async () => {
    DI.register(UserSource).as(PrincipalSource);
    DI.register(EveryTenantInstancesController).as(BaseController);
    const model = new RbacModel({
      roles: new MemoryRoleStore([operator]),
      assignments: new MemoryAssignmentStore([held('tenant-op', ACME), held('chief', GLOBAL), held('team-op', { type: 'team', id: 't-1' })]),
    });
    await bootRealHttp({
      model,
      extra: {
        // The package defaults name service roles of other installed packages, which this model does not define.
        'authz.rbac.serviceRoles': {},
        'http.routes.middlewares': ['TenantMiddleware'],
        'tenancy.registry': 'MemoryTenantRegistry',
        'tenancy.http.resolvers': ['header'],
        'tenancy.http.header': 'x-tenant',
      },
    });
    const { inner } = await tenantRegistry();
    if (!(inner instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
    for (const id of ['acme', 'globex']) inner.add({ id });
  });

  after(async () => {
    await stopHttp();
    DI.unregister(EveryTenantInstancesController);
    DI.unregister(UserSource);
    DI.uncache(UserSource);
  });

  // `w-<tenant>` waits and `f-<tenant>` failed; `none` belongs to no tenant
  beforeEach(async () => {
    await WorkflowEventModel.destroy().where('Id', '>', 0);
    await WorkflowInstanceModel.destroy().where('Workflow', 'http-tenant-order');
    for (const tenant of ['acme', 'globex', null]) {
      await instance(`w-${tenant ?? 'none'}`, tenant, 'waiting');
      await instance(`f-${tenant ?? 'none'}`, tenant, 'failed');
    }
  });

  /** Status per route on the instances of `tenant`. */
  const statuses = async (headers: Headers, tenant: string) => {
    const calls: Array<[string, () => Promise<{ status: number }>]> = [
      ['show', () => req().get(`workflow/instances/w-${tenant}`).set(headers)],
      ['payload', () => req().get(`workflow/instances/w-${tenant}/payload`).set(headers)],
      ['signal', () => req().post(`workflow/instances/w-${tenant}/signals/go`).set(headers).send({})],
      ['cancel', () => req().post(`workflow/instances/w-${tenant}/cancel`).set(headers).send({})],
      ['retry', () => req().post(`workflow/instances/f-${tenant}/retry`).set(headers)],
    ];
    const out: Array<[string, number]> = [];
    for (const [name, call] of calls) out.push([name, (await call()).status]);
    return Object.fromEntries(out);
  };
  const PASSES = { show: 200, payload: 200, signal: 202, cancel: 202, retry: 202 };
  const every = (status: number) => ({ show: status, payload: status, signal: status, cancel: status, retry: status });

  /** Ids a signal, a cancel or a retry reached. */
  const changed = async () => {
    const signalled = (await WorkflowEventModel.all()).map((e) => e.InstanceId);
    const moved = (await WorkflowInstanceModel.all()).filter((i) => i.CancelRequested || (i.Id.startsWith('f-') && i.Status !== 'failed')).map((i) => i.Id);
    return [...new Set([...signalled, ...moved])].sort();
  };
  const idsOf = async (headers: Headers) => ((await req().get('workflow/instances').set(headers)).body as { items: { id: string }[] }).items.map((i) => i.id);

  it("a role held at tenant:acme operates acme's instances in a request inside acme", async () => {
    const headers = as('tenant-op', 'acme');
    expect(await idsOf(headers)).to.deep.eq(['f-acme', 'w-acme']);
    expect(await statuses(headers, 'acme')).to.deep.eq(PASSES);
    expect(await changed()).to.deep.eq(['f-acme', 'w-acme']);

    const started = await req().post('workflow/instances').set(headers).send({ workflow: 'http-tenant-order', id: 'acme:1' });
    expect(started).to.have.status(201);
    expect((await WorkflowInstanceModel.where('Id', 'acme:1').first())?.Tenant).to.eq('acme');
  });

  it('the same person inside globex, a tenant they may enter, gets 403 everywhere, the signal included', async () => {
    const headers = as('tenant-op', 'globex');
    expect(await req().get('workflow/instances').set(headers)).to.have.status(403);
    expect(await req().post('workflow/instances').set(headers).send({ workflow: 'http-tenant-order' })).to.have.status(403);
    expect(await statuses(headers, 'globex')).to.deep.eq(every(403));
    expect(await changed()).to.deep.eq([]);
  });

  it('inside acme an instance of globex or of no tenant is not found, and nothing reaches it', async () => {
    for (const user of ['tenant-op', 'chief']) {
      for (const other of ['globex', 'none']) expect(await statuses(as(user, 'acme'), other), `${user} ${other}`).to.deep.eq(every(404));
    }
    expect(await changed()).to.deep.eq([]);
  });

  it('a role held at $global passes in every tenant', async () => {
    for (const tenant of ['acme', 'globex']) expect(await statuses(as('chief', tenant), tenant), tenant).to.deep.eq(PASSES);
  });

  it('a token limited to acme works inside acme only, and never signs a signal', async () => {
    const ceiling = { 'x-test-ceiling': 'acme' };
    expect(await statuses(as('chief', 'acme', ceiling), 'acme')).to.deep.eq({ ...PASSES, signal: 403 });
    expect(await statuses(as('chief', 'globex', ceiling), 'globex')).to.deep.eq(every(403));
  });

  it('across all tenants every route needs a role held at $global, the signal included', async () => {
    const signal = (user: string, id: string) => req().post(`every/instances/${id}/signals/go`).set(as(user, 'acme')).send({});
    const ids = ['w-acme', 'w-globex', 'w-none'];
    for (const id of ids) expect(await signal('tenant-op', id), id).to.have.status(403);
    expect(await req().get('every/instances').set(as('tenant-op', 'acme'))).to.have.status(403);
    expect(await changed()).to.deep.eq([]);

    for (const id of ids) expect(await signal('chief', id), id).to.have.status(202);
    expect(await changed()).to.deep.eq(ids);
  });

  it('a role held below the tenant does not open the signal route inside it', async () => {
    expect(await statuses(as('team-op', 'acme'), 'acme')).to.deep.eq(every(403));
  });
});
