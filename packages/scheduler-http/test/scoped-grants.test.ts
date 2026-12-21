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

import { ErrorsController, MaintenanceController, RunsController, SchedulesController, SCHEDULER_MANAGE, SCHEDULER_READ, SCHEDULER_RUN } from '../src/index.js';
import { bootHttp, JSON_HEADERS, req, stopHttp } from './common.js';
import { FakeSchedulerService, makeRun, makeSchedule, RUN_ID, SCHEDULE_NAME } from './fakes/fake-scheduler.js';

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };

/** `x-test-user: <id>` signs in as that user; `x-test-ceiling-org: <id>` limits it to that org, as a scoped token does. */
class UserSource extends PrincipalSource {
  public readonly name = 'scheduler-test-user';
  public readonly order = 1;

  public async authenticate(req: Request): Promise<Principal | null> {
    const user = req.headers['x-test-user'];
    if (typeof user !== 'string' || user === '') return null;
    const org = req.headers['x-test-ceiling-org'];
    return userPrincipal(user, { identity: { Login: user }, ...(typeof org === 'string' ? { ceiling: { resources: [{ type: 'org', id: org }] } } : {}) });
  }
}

const operator: RoleDef = { name: 'operator', extends: [], grants: [SCHEDULER_READ, SCHEDULER_RUN, SCHEDULER_MANAGE].map((permission) => ({ permission })), assignable: true, source: 'test' };
const barred: RoleDef = { ...operator, name: 'barred', deny: true };
const held = (user: string, role: string, scope: ResourceRef): Assignment => ({ id: `${user}-${role}`, subject: { type: 'user', id: user }, role, scope, source: 'test' });

const routes: Array<[string, (headers: Record<string, string>) => Promise<{ status: number }>]> = [
  ['list schedules', (h) => req().get('scheduler/schedules').set(h)],
  ['run now', (h) => req().post(`scheduler/schedules/${SCHEDULE_NAME}/runs`).set(h).send({})],
  ['pause', (h) => req().post(`scheduler/schedules/${SCHEDULE_NAME}/pause`).set(h).send({})],
  ['list runs', (h) => req().get('scheduler/runs').set(h)],
  ['cancel a run', (h) => req().post(`scheduler/runs/${RUN_ID}/cancel`).set(h)],
  ['prune', (h) => req().post('scheduler/prune').set(h)],
];

describe('scheduler-http: grants held in one scope', function () {
  this.timeout(25000);

  let fake: FakeSchedulerService;

  before(async () => {
    DI.register(UserSource).as(PrincipalSource);
    const model = new RbacModel({
      roles: new MemoryRoleStore([operator, barred]),
      assignments: new MemoryAssignmentStore([held('chief', 'operator', GLOBAL), held('regional', 'operator', ORG_7), held('limited', 'operator', GLOBAL), held('limited', 'barred', ORG_7)]),
    });
    // The package defaults name service roles of other installed packages, which this model does not define.
    fake = await bootHttp({ model, config: { 'authz.rbac.serviceRoles': {} } });
  });

  after(async () => {
    await stopHttp();
    DI.unregister(UserSource);
    DI.uncache(UserSource);
  });

  beforeEach(() => {
    fake.reset();
    fake.schedules = [makeSchedule()];
    fake.runs.set(RUN_ID, makeRun());
  });

  const statuses = async (headers: Record<string, string>) => {
    const out: Array<[string, number]> = [];
    for (const [name, call] of routes) out.push([name, (await call({ ...JSON_HEADERS, ...headers })).status]);
    return Object.fromEntries(out);
  };

  it('names $global on the routes over rows no tenant owns', () => {
    const platform: string[] = [];
    for (const controller of [SchedulesController, RunsController, ErrorsController, MaintenanceController]) {
      for (const [method, rule] of accessDescriptorOf(controller)?.Access ?? []) {
        expect(rule.options.resource, `${controller.name}.${String(method)}`).to.be.a('function');
        if (extractorType(rule.options.resource) === GLOBAL.type) platform.push(`${controller.name}.${String(method)}`);
      }
    }
    expect(platform.sort()).to.deep.eq(['ErrorsController.list', 'ErrorsController.setStatus', 'MaintenanceController.prune', 'SchedulesController.events']);
  });

  it('lets a role held at $global reach every route', async () => {
    expect(Object.values(await statuses({ 'x-test-user': 'chief' }))).to.not.include(403);
  });

  it('refuses a role held in one org, and a token limited to one org, on every route', async () => {
    const callers: Record<string, string>[] = [{ 'x-test-user': 'regional' }, { 'x-test-user': 'chief', 'x-test-ceiling-org': 'org-7' }];
    for (const headers of callers) {
      expect(new Set(Object.values(await statuses(headers))), JSON.stringify(headers)).to.deep.eq(new Set([403]));
    }
    expect(fake.calls).to.deep.eq([]);
  });

  it('a role held at $global and barred in one org still runs the global scheduler', async () => {
    expect(Object.values(await statuses({ 'x-test-user': 'limited' }))).to.not.include(403);
  });
});
