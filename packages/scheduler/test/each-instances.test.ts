import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import {
  defineSchedule,
  RunModel,
  Scheduler,
  ScheduledTask,
  ScheduleInstances,
  ScheduleModel,
  ScheduleRunHook,
  undefineSchedule,
} from '../src/index.js';
import type { FakeClock, ScheduleRunInfo } from '../src/index.js';
import type { Log } from '@spinajs/log-common';
import { bootTestEnv } from './support/env.js';
import { deferred, queuedRun } from './support/fixtures.js';
import { resetTestTenancy, testTenancy, withoutTenantSource } from './support/tenancy.js';

// Stands in for @spinajs/tenancy/scheduler: a tenant instance's run starts only inside its tenant.
class EntersTenant extends ScheduleRunHook {
  public aroundRun<T>(run: ScheduleRunInfo, next: () => Promise<T>): Promise<T> {
    return testTenancy.enter(run.tenant?.id, next);
  }
}

let gate = deferred();
class Quick extends ScheduledTask {
  public execute() {
    return Promise.resolve('done');
  }
}
class Held extends ScheduledTask {
  public async execute() {
    await gate.promise;
  }
}

const at = (time: string) => Date.parse(`2026-01-05T${time}Z`);
const scheduler = (): Promise<Scheduler> => DI.resolve(Scheduler, [{ replicaId: 'r1', autoStart: false }]);
async function tick(s: Scheduler): Promise<void> {
  await s.tickOnce();
  await s.idle();
}
const instancesOf = async (name: string) =>
  (await ScheduleModel.where('Name', name).orderBy('Tenant')).map((r) => [r.Tenant, r.Orphaned, r.NextRunAt]);
const runsOf = async (name: string) => (await RunModel.where('Schedule', name)).map((r) => [r.Tenant, r.Status]);
const boot = (concurrency: number) =>
  bootTestEnv({ now: '2026-01-05T10:00:30Z', scheduler: { tenancy: { reconcileInterval: 1000, concurrency } } });

describe("tenancy: 'each' in the loop", () => {
  let clock: FakeClock;

  before(() => {
    DI.register(EntersTenant).as(ScheduleRunHook);
  });
  after(() => DI.unregister(ScheduleRunHook, EntersTenant));

  beforeEach(() => {
    testTenancy.tenants = ['acme', 'globex'];
    gate = deferred();
    defineSchedule(Quick, 'close-day', { every: '1m', tenancy: 'each' });
    defineSchedule(Quick, 'nightly', { every: '1m' });
  });

  afterEach(() => {
    sinon.restore();
    resetTestTenancy();
    gate.resolve();
    ['close-day', 'nightly', 'held-each', 'pausing-each'].forEach(undefineSchedule);
  });

  it('gives every active tenant an instance and the schedule no global row', async () => {
    ({ clock } = await boot(10));
    await tick(await scheduler());

    expect(await instancesOf('close-day')).to.deep.eq([
      ['acme', false, at('10:01:00')],
      ['globex', false, at('10:01:00')],
    ]);
    expect(await instancesOf('nightly')).to.deep.eq([['', false, at('10:01:00')]]);
  });

  it('runs every instance, each run naming its tenant, beside the global schedule', async () => {
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    clock.set(at('10:01:00'));
    await tick(s);

    expect(await runsOf('close-day')).to.have.deep.members([
      ['acme', 'succeeded'],
      ['globex', 'succeeded'],
    ]);
    expect(await runsOf('nightly')).to.deep.eq([[null, 'succeeded']]);
  });

  it('orphans the instance of a tenant that is no longer active and revives it without the occurrences it missed', async () => {
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);

    testTenancy.tenants = ['acme'];
    clock.set(at('10:05:00'));
    await tick(s);
    expect((await instancesOf('close-day'))[1]).to.deep.eq(['globex', true, at('10:01:00')]);

    testTenancy.tenants = ['acme', 'globex'];
    clock.set(at('10:07:30'));
    await tick(s);
    expect((await instancesOf('close-day'))[1]).to.deep.eq(['globex', false, at('10:08:00')]);
    expect(await RunModel.where({ Schedule: 'close-day', Tenant: 'globex' })).to.deep.eq([]);
  });

  it('orphans a global row of a schedule that now runs per tenant, and never fires it', async () => {
    ({ clock } = await boot(10));
    await ScheduleModel.create({
      Name: 'close-day',
      Tenant: '',
      Definition: {},
      DefinitionHash: 'old',
      NextRunAt: at('10:01:00'),
      Paused: false,
      HardPaused: false,
      ConsecutiveFailures: 0,
      Orphaned: false,
      UpdatedAt: 0,
    });
    const s = await scheduler();
    await tick(s);
    clock.set(at('10:01:00'));
    await tick(s);

    expect((await instancesOf('close-day'))[0]).to.deep.eq(['', true, at('10:01:00')]);
    expect(await RunModel.query().where('Schedule', 'close-day').whereNull('Tenant')).to.deep.eq([]);
  });

  it('never fires a row of the other kind that appeared after the sync', async () => {
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    const row = { Definition: {}, DefinitionHash: 'old', NextRunAt: at('10:01:00'), Paused: false, HardPaused: false };
    const state = { ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: 0 };
    await ScheduleModel.create({ Name: 'nightly', Tenant: 'acme', ...row, ...state });
    await ScheduleModel.create({ Name: 'close-day', Tenant: '', ...row, ...state });
    clock.set(at('10:01:00'));
    await tick(s);

    expect(await RunModel.where({ Schedule: 'nightly', Tenant: 'acme' })).to.deep.eq([]);
    expect(await RunModel.query().where('Schedule', 'close-day').whereNull('Tenant')).to.deep.eq([]);
    expect(await runsOf('close-day')).to.have.deep.members([
      ['acme', 'succeeded'],
      ['globex', 'succeeded'],
    ]);
  });

  it('leaves every instance as it is while the tenant source fails', async () => {
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    testTenancy.fail = true;
    clock.set(at('10:00:40'));
    await tick(s);

    expect(await instancesOf('close-day')).to.deep.eq([
      ['acme', false, at('10:01:00')],
      ['globex', false, at('10:01:00')],
    ]);
  });

  it('leaves the instances other replicas created alone in a process without a tenant source', async () => {
    ({ clock } = await boot(10));
    await withoutTenantSource(async () => {
      const s = await scheduler();
      await tick(s);
      const row = { Definition: {}, DefinitionHash: 'x', NextRunAt: at('10:02:00'), Paused: true, HardPaused: false };
      for (const tenant of ['acme', 'globex']) {
        await ScheduleModel.create({ Name: 'close-day', Tenant: tenant, ...row, ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: 0 });
      }
      clock.set(at('10:00:40'));
      await tick(s);

      expect(await instancesOf('close-day')).to.deep.eq([
        ['acme', false, at('10:02:00')],
        ['globex', false, at('10:02:00')],
      ]);
    });
  });

  it('fires no instance another replica created in a process without a tenant source, so none is paused by failures', async () => {
    // a refused run is a failure of the instance: with pauseAfterFailures one such replica would pause every tenant's instance
    defineSchedule(Quick, 'pausing-each', { every: '1m', tenancy: 'each', pauseAfterFailures: 1 });
    ({ clock } = await boot(10));
    await withoutTenantSource(async () => {
      const s = await scheduler();
      await tick(s);
      const row = { Definition: {}, DefinitionHash: 'x', NextRunAt: at('10:01:00'), Paused: false, HardPaused: false };
      for (const tenant of ['acme', 'globex']) {
        await ScheduleModel.create({ Name: 'pausing-each', Tenant: tenant, ...row, ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: 0 });
      }
      clock.set(at('10:01:00'));
      await tick(s);

      expect(await runsOf('pausing-each')).to.deep.eq([]);
      const rows = await ScheduleModel.where('Name', 'pausing-each').orderBy('Tenant');
      expect(rows.map((r) => [r.Tenant, r.Paused, r.ConsecutiveFailures, r.NextRunAt])).to.deep.eq([
        ['acme', false, 0, at('10:01:00')],
        ['globex', false, 0, at('10:01:00')],
      ]);
    });
  });

  it('warns when a pass orphans every instance of a per-tenant schedule', async () => {
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    const warn = sinon.stub(Reflect.get(DI.resolve(ScheduleInstances), 'Log') as Log, 'warn');
    testTenancy.tenants = ['acme'];
    clock.set(at('10:00:40'));
    await tick(s);
    expect(warn.called).to.eq(false);

    testTenancy.tenants = [];
    clock.set(at('10:00:50'));
    await tick(s);
    expect(warn.args.map((a) => a.map(String).join(' '))).to.deep.eq([
      'scheduler: this pass orphans every live instance of the per-tenant schedules (1): the tenant source lists none of their tenants as active; a prune across all tenants now deletes their pause state',
    ]);
  });

  it('creates no instance and runs nothing while the tenant source lists no tenant', async () => {
    resetTestTenancy();
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    clock.set(at('10:01:00'));
    await tick(s);

    expect(await instancesOf('close-day')).to.deep.eq([]);
    expect(await runsOf('close-day')).to.deep.eq([]);
  });

  it('starts no more tenant runs than the replica may hold, and the rest on a later tick', async () => {
    undefineSchedule('close-day');
    defineSchedule(Held, 'held-each', { every: '1m', tenancy: 'each' });
    ({ clock } = await boot(1));
    const s = await scheduler();
    await tick(s);
    clock.set(at('10:01:00'));
    await s.tickOnce();

    const first = await RunModel.where('Schedule', 'held-each');
    expect(first.map((r) => r.Status)).to.deep.eq(['running']);
    const waiting = first[0].Tenant === 'acme' ? 'globex' : 'acme';
    expect((await ScheduleModel.where({ Name: 'held-each', Tenant: waiting }).first()).NextRunAt).to.eq(
      at('10:01:00'),
    );

    gate.resolve();
    await s.idle();
    clock.set(at('10:01:01'));
    await tick(s);
    expect(await runsOf('held-each')).to.have.deep.members([
      ['acme', 'succeeded'],
      ['globex', 'succeeded'],
    ]);
  });

  it('pages past queued tenant runs it could not claim, so a tick ends', async () => {
    // a task that holds its slot: one that ends at once frees a slot while the tick still pages, and the count would depend on timing
    undefineSchedule('close-day');
    defineSchedule(Held, 'close-day', { every: '1m', tenancy: 'each' });
    testTenancy.tenants = Array.from({ length: 60 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    ({ clock } = await boot(10));
    const s = await scheduler();
    await tick(s);
    await ScheduleModel.update({ Paused: true }).where('Name', 'close-day');
    for (const tenant of testTenancy.tenants) await queuedRun('close-day', at('10:00:30'), { Tenant: tenant });

    await s.tickOnce();

    expect((await RunModel.where('Schedule', 'close-day').where('Status', 'queued')).length).to.eq(50);
    gate.resolve();
    await s.idle();
  });
});
