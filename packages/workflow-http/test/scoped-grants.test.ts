import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { GLOBAL } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { accessDescriptorOf, extractorType, PrincipalSource } from '@spinajs/authz-http';
import { MemoryAssignmentStore, MemoryRoleStore, RbacModel } from '@spinajs/authz-rbac';
import type { Assignment, RoleDef } from '@spinajs/authz-rbac';
import { userPrincipal } from '@spinajs/authz-testing';
import type { Request } from '@spinajs/http';

import { WORKFLOW_MANAGE, WORKFLOW_READ, WORKFLOW_READ_PAYLOAD, WORKFLOW_SIGNAL, WorkflowInstancesController } from '../src/index.js';
import { bootHttp, req, stopHttp } from './common.js';
import { FakeWorkflowService, INSTANCE_ID } from './fakes/fake-workflow.js';

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };
const HEADERS = { Accept: 'application/json', Connection: 'close' };

/** `x-test-user: <id>` signs in as that user; `x-test-ceiling-org: <id>` limits it to that org, as a scoped token does. */
class UserSource extends PrincipalSource {
  public readonly name = 'workflow-test-user';
  public readonly order = 1;

  public async authenticate(req: Request): Promise<Principal | null> {
    const user = req.headers['x-test-user'];
    if (typeof user !== 'string' || user === '') return null;
    const org = req.headers['x-test-ceiling-org'];
    return userPrincipal(user, typeof org === 'string' ? { ceiling: { resources: [{ type: 'org', id: org }] } } : {});
  }
}

const operator: RoleDef = { name: 'operator', extends: [], grants: [WORKFLOW_READ, WORKFLOW_READ_PAYLOAD, WORKFLOW_SIGNAL, WORKFLOW_MANAGE].map((permission) => ({ permission })), assignable: true, source: 'test' };
const held = (user: string, role: string, scope: ResourceRef): Assignment => ({ id: `${user}-${role}`, subject: { type: 'user', id: user }, role, scope, source: 'test' });

const routes: Array<[string, (headers: Record<string, string>) => Promise<{ status: number }>]> = [
  ['list', (h) => req().get('workflow/instances').set(h)],
  ['show', (h) => req().get(`workflow/instances/${INSTANCE_ID}`).set(h)],
  ['payload', (h) => req().get(`workflow/instances/${INSTANCE_ID}/payload`).set(h)],
  ['start', (h) => req().post('workflow/instances').set(h).send({ workflow: 'order', input: { order: 'B-2' } })],
  ['cancel', (h) => req().post(`workflow/instances/${INSTANCE_ID}/cancel`).set(h).send({})],
  ['retry', (h) => req().post(`workflow/instances/${INSTANCE_ID}/retry`).set(h)],
];

describe('workflow-http: grants held in one scope', function () {
  this.timeout(25000);

  let fake: FakeWorkflowService;

  before(async () => {
    DI.register(UserSource).as(PrincipalSource);
    const model = new RbacModel({ roles: new MemoryRoleStore([operator]), assignments: new MemoryAssignmentStore([held('chief', 'operator', GLOBAL), held('regional', 'operator', ORG_7)]) });
    // The package defaults name service roles of other installed packages, which this model does not define.
    fake = await bootHttp({ model, extra: { 'authz.rbac.serviceRoles': {} } });
  });

  after(async () => {
    await stopHttp();
    DI.unregister(UserSource);
    DI.uncache(UserSource);
  });

  beforeEach(() => fake.reset());

  const statuses = async (headers: Record<string, string>) => {
    const out: Array<[string, number]> = [];
    for (const [name, call] of routes) out.push([name, (await call({ ...HEADERS, ...headers })).status]);
    return Object.fromEntries(out);
  };

  it('checks every route but the signal at $global', () => {
    const access = accessDescriptorOf(WorkflowInstancesController)?.Access;
    for (const method of ['list', 'show', 'payload', 'start', 'cancel', 'retry']) {
      expect(extractorType(access?.get(method)?.options.resource), method).to.eq(GLOBAL.type);
    }
    expect(access?.get('signal')?.options.resource).to.eq(undefined);
  });

  it('lets a role held at $global reach every route', async () => {
    expect(Object.values(await statuses({ 'x-test-user': 'chief' }))).to.not.include(403);
  });

  it('refuses a role held in one org, and a token limited to one org, everything but the signal', async () => {
    const callers: Record<string, string>[] = [{ 'x-test-user': 'regional' }, { 'x-test-user': 'chief', 'x-test-ceiling-org': 'org-7' }];
    for (const headers of callers) {
      expect(new Set(Object.values(await statuses(headers))), JSON.stringify(headers)).to.deep.eq(new Set([403]));
    }
    expect(fake.calls).to.deep.eq([]);
  });

  it('leaves the signal to the waiting step: a role held in one org still sends one', async () => {
    const res = await req().post(`workflow/instances/${INSTANCE_ID}/signals/decision`).set({ ...HEADERS, 'x-test-user': 'regional' }).send({});
    expect(res).to.have.status(202);
  });
});
