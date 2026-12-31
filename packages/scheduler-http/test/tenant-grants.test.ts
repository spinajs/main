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
import { Clock, DbTimeSource, DefaultSchedulerService, FakeClock, RunModel, Schedule, ScheduledTask, ScheduleModel, Scheduler, SchedulerService } from '@spinajs/scheduler';
import { MemoryTenantRegistry, TenancyServices, tenantRegistry } from '@spinajs/tenancy';
import '@spinajs/tenancy/scheduler';
import { AllTenants, NoTenant } from '@spinajs/tenancy-http';

import { SCHEDULER_MANAGE, SCHEDULER_READ, SCHEDULER_RUN, SchedulesController } from '../src/index.js';
import { bootRealHttp, JSON_HEADERS, req, stopHttp } from './common.js';
import { events, openSse } from './sse-client.js';
import type { ISseFrame } from './sse-client.js';

const EACH = 'http-each-tenant';
const PLATFORM_ONLY = 'http-no-tenant';
const ACME: ResourceRef = { type: 'tenant', id: 'acme' };
const GLOBEX: ResourceRef = { type: 'tenant', id: 'globex' };

@Schedule(EACH, { manual: true, tenancy: 'each' })
export class EachTenantTask extends ScheduledTask {
  public execute() {
    return Promise.resolve(null);
  }
}

@Schedule(PLATFORM_ONLY, { manual: true })
export class NoTenantTask extends ScheduledTask {
  public execute() {
    return Promise.resolve(null);
  }
}

/** What an app mounts for its platform operators. */
@NoTenant()
@BasePath('platform/schedules')
class PlatformSchedulesController extends SchedulesController {}

@AllTenants('operators follow the schedules of every tenant')
@BasePath('fleet/schedules')
class FleetSchedulesController extends SchedulesController {}

/** Every user is a member of both tenants; `x-test-ceiling` limits the credential to one of them, as a scoped token does. */
class UserSource extends PrincipalSource {
  public readonly name = 'scheduler-test-tenant-user';
  public readonly order = 1;

  public authenticate(r: Request): Promise<Principal | null> {
    const user = r.headers['x-test-user'];
    if (typeof user !== 'string' || user === '') return Promise.resolve(null);
    const tenant = r.headers['x-test-ceiling'];
    const ceiling = typeof tenant === 'string' ? { ceiling: { resources: [{ type: 'tenant', id: tenant }] } } : {};
    return Promise.resolve(userPrincipal(user, { identity: { Login: user }, attributes: { tenants: ['acme', 'globex'] }, ...ceiling }));
  }
}

const operator: RoleDef = { name: 'operator', extends: [], grants: [SCHEDULER_READ, SCHEDULER_RUN, SCHEDULER_MANAGE].map((permission) => ({ permission })), assignable: true, source: 'test' };
const barred: RoleDef = { ...operator, name: 'barred', deny: true };
const held = (user: string, role: string, scope: ResourceRef): Assignment => ({ id: `${user}-${role}`, subject: { type: 'user', id: user }, role, scope, source: 'test' });

type Headers = Record<string, string>;
const as = (user: string, tenant: string, extra: Headers = {}): Headers => ({ ...JSON_HEADERS, 'x-test-user': user, 'x-tenant': tenant, ...extra });

describe('scheduler-http: grants held in one tenant', function () {
  this.timeout(60000);

  const clock = new FakeClock('2026-01-05T10:00:00.000Z');
  const runs: Record<string, string> = {};
  let scheduler: Scheduler;

  before(async () => {
    // Earlier suites leave these cached with the default registry.
    DI.uncache(TenancyServices);
    DI.register(UserSource).as(PrincipalSource);
    DI.register(PlatformSchedulesController).as(BaseController);
    DI.register(FleetSchedulesController).as(BaseController);
    const model = new RbacModel({
      roles: new MemoryRoleStore([operator, barred]),
      assignments: new MemoryAssignmentStore([held('tenant-op', 'operator', ACME), held('chief', 'operator', GLOBAL), held('limited', 'operator', GLOBAL), held('limited', 'barred', GLOBEX)]),
    });
    await bootRealHttp(
      {
        model,
        scheduler: { enabled: false, retention: { enabled: false } },
        connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'queue', Migration: { Table: 'orm_migrations' } }],
        config: {
          // The package defaults name service roles of other installed packages, which this model does not define.
          'authz.rbac.serviceRoles': {},
          queue: { default: 'black-hole', routing: {}, connections: [{ name: 'black-hole', service: 'BlackHoleQueueClient' }] },
          'http.routes.middlewares': ['TenantMiddleware'],
          'tenancy.registry': 'MemoryTenantRegistry',
          'tenancy.http.resolvers': ['header'],
          'tenancy.http.header': 'x-tenant',
        },
      },
      () => {
        DI.register(DefaultSchedulerService).as(SchedulerService);
        DI.register(() => clock).as(Clock);
        DI.register(() => clock.dbSource).as(DbTimeSource);
      },
    );
    const { inner } = await tenantRegistry();
    if (!(inner instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
    for (const id of ['acme', 'globex']) inner.add({ id });
    await DI.resolve(SchedulerService);
    scheduler = await DI.resolve(Scheduler, [{ replicaId: 'http-tenant-grants', autoStart: false }]);
    // the first pass gives each tenant its instance
    await scheduler.tickOnce();
    for (const tenant of ['acme', 'globex']) {
      const accepted = await req().post(`scheduler/schedules/${EACH}/runs`).set(as('chief', tenant)).send({});
      runs[tenant] = (accepted.body as { runId: string }).runId;
    }
    await scheduler.tickOnce();
    await scheduler.idle();
  });

  after(async () => {
    await scheduler?.stop();
    await stopHttp();
    DI.uncache(TenancyServices);
    DI.unregister(PlatformSchedulesController);
    DI.unregister(FleetSchedulesController);
    DI.unregister(UserSource);
    DI.uncache(UserSource);
  });

  /** Status per route; `tenant` owns the run ids. */
  const statuses = async (headers: Headers, tenant: string) => {
    const calls: Array<[string, () => Promise<{ status: number }>]> = [
      ['list', () => req().get('scheduler/schedules').set(headers)],
      ['show', () => req().get(`scheduler/schedules/${EACH}`).set(headers)],
      ['pause', () => req().post(`scheduler/schedules/${EACH}/pause`).set(headers).send({})],
      ['resume', () => req().post(`scheduler/schedules/${EACH}/resume`).set(headers)],
      ['retryFailed', () => req().post(`scheduler/schedules/${EACH}/retry-failed`).set(headers).send({ since: '2026-01-01T00:00:00Z' })],
      ['runs', () => req().get('scheduler/runs').set(headers)],
      ['run', () => req().get(`scheduler/runs/${runs[tenant]}`).set(headers)],
    ];
    const out: Array<[string, number]> = [];
    for (const [name, call] of calls) out.push([name, (await call()).status]);
    return Object.fromEntries(out);
  };
  const PASSES = { list: 200, show: 200, pause: 200, resume: 200, retryFailed: 202, runs: 200, run: 200 };
  const REFUSED = { list: 403, show: 403, pause: 403, resume: 403, retryFailed: 403, runs: 403, run: 403 };
  const pausedTenants = async () => (await ScheduleModel.where('Paused', true)).map((r) => r.Tenant);

  it("a role held at tenant:acme operates acme's schedules and runs in a request inside acme", async () => {
    const headers = as('tenant-op', 'acme');
    expect(await statuses(headers, 'acme')).to.deep.eq(PASSES);

    const list = await req().get('scheduler/schedules').set(headers);
    expect((list.body as { name: string; tenant?: string }[]).map((s) => [s.name, s.tenant])).to.deep.eq([[EACH, 'acme']]);

    await req().post(`scheduler/schedules/${EACH}/pause`).set(headers).send({});
    expect(await pausedTenants()).to.deep.eq(['acme']);
    await req().post(`scheduler/schedules/${EACH}/resume`).set(headers);
  });

  it('the same person inside globex, a tenant they may enter, gets 403 and changes nothing', async () => {
    const before = await RunModel.count();
    expect(await statuses(as('tenant-op', 'globex'), 'globex')).to.deep.eq(REFUSED);
    expect(await req().post(`scheduler/schedules/${EACH}/runs`).set(as('tenant-op', 'globex')).send({})).to.have.status(403);
    expect(await req().post(`scheduler/runs/${runs.globex}/retry`).set(as('tenant-op', 'globex')).send({})).to.have.status(403);
    expect(await RunModel.count()).to.eq(before);
    expect(await pausedTenants()).to.deep.eq([]);
  });

  it('inside acme the runs of globex and the schedules of no tenant are not found', async () => {
    const headers = as('tenant-op', 'acme');
    for (const call of [
      req().get(`scheduler/runs/${runs.globex}`),
      req().post(`scheduler/runs/${runs.globex}/cancel`),
      req().post(`scheduler/runs/${runs.globex}/retry`).send({}),
      req().get(`scheduler/schedules/${PLATFORM_ONLY}`),
      req().post(`scheduler/schedules/${PLATFORM_ONLY}/runs`).send({}),
      req().post(`scheduler/schedules/${PLATFORM_ONLY}/pause`).send({}),
    ]) {
      expect(await call.set(headers)).to.have.status(404);
    }
  });

  it('streams a run of the own tenant, and none of another', async () => {
    const accept = { Accept: 'text/event-stream, application/json;q=0.5' };
    const own = await openSse(`/scheduler/runs/${runs.acme}/events`, as('tenant-op', 'acme', accept));
    await own.ended;
    expect(own.status).to.eq(200);
    expect(new Set(events(own.frames).map((f) => (JSON.parse(f.data ?? '{}') as { runId?: string }).runId))).to.deep.eq(new Set([runs.acme]));

    for (const [tenant, run, status] of [
      ['acme', runs.globex, 404],
      ['globex', runs.globex, 403],
    ] as const) {
      const refused = await openSse(`/scheduler/runs/${run}/events`, as('tenant-op', tenant, accept));
      refused.close();
      expect(refused.status, tenant).to.eq(status);
    }
  });

  it('error groups, schedule streams and prune stay with a role held at $global', async () => {
    const tenantOp = as('tenant-op', 'acme');
    for (const call of [req().get('scheduler/errors'), req().patch('scheduler/errors/abc').send({ status: 'ignored' }), req().get(`scheduler/schedules/${EACH}/events`), req().post('scheduler/prune')]) {
      const res = await call.set(tenantOp);
      expect(res).to.have.status(403);
      expect(res.body).to.deep.include({ resource: { type: '$global' } });
    }
    expect(await req().get('scheduler/errors').set(as('chief', 'acme'))).to.have.status(200);
  });

  it('across all tenants a schedule stream carries the runs of every tenant', async () => {
    const accept = { Accept: 'text/event-stream, application/json;q=0.5' };
    const stream = await openSse(`/fleet/schedules/${EACH}/events`, as('chief', 'acme', { ...accept, 'Last-Event-ID': '0' }));
    try {
      expect(stream.status).to.eq(200);
      const runIds = (frames: ISseFrame[]) => new Set(events(frames).map((f) => (JSON.parse(f.data ?? '{}') as { runId?: string }).runId));
      const frames = await stream.waitFor((f) => runIds(f).size === 2);
      expect([...runIds(frames)]).to.have.members([runs.acme, runs.globex]);
    } finally {
      stream.close();
    }

    const unknown = await openSse('/fleet/schedules/nope/events', as('chief', 'acme', accept));
    unknown.close();
    expect(unknown.status).to.eq(404);
  });

  it('a role held at $global passes in every tenant, except one that bars it', async () => {
    for (const tenant of ['acme', 'globex']) expect(await statuses(as('chief', tenant), tenant), tenant).to.deep.eq(PASSES);
    expect(await statuses(as('limited', 'acme'), 'acme')).to.deep.eq(PASSES);
    expect(await statuses(as('limited', 'globex'), 'globex')).to.deep.eq(REFUSED);
  });

  it('a token limited to acme works inside acme only', async () => {
    const ceiling = { 'x-test-ceiling': 'acme' };
    expect(await statuses(as('chief', 'acme', ceiling), 'acme')).to.deep.eq(PASSES);
    expect(await statuses(as('chief', 'globex', ceiling), 'globex')).to.deep.eq(REFUSED);
  });

  it('a request with no tenant needs a role held at $global, and reaches the schedules of no tenant', async () => {
    expect(await req().get('platform/schedules').set(as('tenant-op', 'acme'))).to.have.status(403);
    const list = await req().get('platform/schedules').set(as('chief', 'acme'));
    expect(list).to.have.status(200);
    const names = (list.body as { name: string }[]).map((s) => s.name);
    expect(names).to.include(PLATFORM_ONLY).and.not.include(EACH);
  });
});
