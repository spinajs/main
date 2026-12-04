import { expect } from 'chai';
import { DI } from '@spinajs/di';
import {
  defineSchedule,
  ErrorGroupModel,
  ErrorGroupNotFound,
  NoScheduleTenancy,
  RunModel,
  RunNotFound,
  ScheduleModel,
  ScheduleNotFound,
  SchedulerPauseCommand,
  SchedulerPruneCommand,
  SchedulerScopeRefused,
  SchedulerService,
  ScheduleTenantRequired,
  ScheduledTask,
  undefineSchedule,
} from '../src/index.js';
import type { ScheduleInfo, ScheduleVisibility, TriggeredBy } from '../src/index.js';
import { captureConsole } from './support/console.js';
import { bootTestEnv } from './support/env.js';
import { resetTestTenancy, testTenancy } from './support/tenancy.js';

class Quick extends ScheduledTask {
  public execute() {
    return Promise.resolve('done');
  }
}

const by: TriggeredBy = { kind: 'user', id: '1' };
const T = Date.parse('2026-01-05T10:00:00Z');
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'done',
    (err: unknown) => err,
  );
const instanceRow = (tenant: string): Promise<ScheduleModel> =>
  ScheduleModel.where({ Name: 'close-day', Tenant: tenant }).first();
const ALL: ScheduleVisibility = { kind: 'all' };
const NONE: ScheduleVisibility = { kind: 'none' };
const inTenant = (id: string): ScheduleVisibility => ({ kind: 'tenant', id });
// a run of the whole suite leaves schedules other files declared in the registry, and their global rows
const ours = (listed: ScheduleInfo[]): ScheduleInfo[] => listed.filter((s) => ['close-day', 'nightly'].includes(s.name));
const errorGroup = (schedule: string, fingerprint: string): Promise<ErrorGroupModel> =>
  ErrorGroupModel.create({
    Schedule: schedule,
    Fingerprint: fingerprint,
    Name: 'Error',
    SampleMessage: `${schedule} data`,
    SampleStack: null,
    Count: 1,
    FirstSeen: T,
    LastSeen: T,
    LastRunId: null,
    Status: 'open',
  });
const scheduleRowOf = (name: string, tenant: string, extra: Partial<ScheduleModel> = {}) =>
  ScheduleModel.create({
    Name: name,
    Tenant: tenant,
    Definition: {},
    DefinitionHash: 'h',
    NextRunAt: null,
    Paused: false,
    HardPaused: false,
    ConsecutiveFailures: 0,
    Orphaned: false,
    UpdatedAt: T,
    ...extra,
  });

describe('the scheduler service and the tenant of its caller', () => {
  let service: SchedulerService;

  beforeEach(async () => {
    defineSchedule(Quick, 'close-day', { every: '1h', tenancy: 'each' });
    defineSchedule(Quick, 'nightly', { every: '1h' });
    await bootTestEnv();
    for (const tenant of ['acme', 'globex']) await scheduleRowOf('close-day', tenant);
    service = await DI.resolve(SchedulerService);
  });

  afterEach(() => {
    resetTestTenancy();
    ['close-day', 'nightly'].forEach(undefineSchedule);
  });

  it('with no tenant scope lists the global schedules only and needs a tenant for a per-tenant schedule', async () => {
    const listed = ours(await service.listSchedules());

    expect(listed.map((s) => s.name)).to.deep.eq(['nightly']);
    expect(listed[0]).to.not.have.property('tenant');
    expect(await failureOf(service.pause('close-day', { triggeredBy: by }))).to.be.instanceOf(ScheduleTenantRequired);
    expect((await service.pause('nightly', { triggeredBy: by })).paused).to.eq(true);
  });

  it('across all tenants lists every instance with its tenant, and still needs a tenant to address one', async () => {
    testTenancy.visibility = ALL;
    const listed = ours(await service.listSchedules());

    expect(listed.map((s) => [s.name, s.tenant ?? '-'])).to.have.deep.members([
      ['close-day', 'acme'],
      ['close-day', 'globex'],
      ['nightly', '-'],
    ]);
    expect(await failureOf(service.pause('close-day', { triggeredBy: by }))).to.be.instanceOf(ScheduleTenantRequired);
  });

  it("inside a tenant scope addresses that tenant's instance and sees nothing else", async () => {
    testTenancy.visibility = inTenant('acme');

    expect((await service.listSchedules()).map((s) => [s.name, s.tenant])).to.deep.eq([['close-day', 'acme']]);
    expect(await service.pause('close-day', { triggeredBy: by })).to.include({
      name: 'close-day',
      tenant: 'acme',
      paused: true,
    });
    expect((await instanceRow('globex')).Paused).to.eq(false);
    expect(await failureOf(service.getSchedule('nightly'))).to.be.instanceOf(ScheduleNotFound);

    await service.resume('close-day', { triggeredBy: by });
    expect((await instanceRow('acme')).Paused).to.eq(false);
  });

  it("queues a manual run of the caller's instance and shows it to that tenant and across all tenants only", async () => {
    testTenancy.visibility = inTenant('acme');
    const { runId } = await service.runNow('close-day', { triggeredBy: by });
    expect((await RunModel.where('Id', runId).first()).Tenant).to.eq('acme');
    expect((await service.getRun(runId)).tenant).to.eq('acme');

    testTenancy.visibility = inTenant('globex');
    expect(await failureOf(service.getRun(runId))).to.be.instanceOf(RunNotFound);
    expect(await failureOf(service.cancel(runId, { triggeredBy: by }))).to.be.instanceOf(RunNotFound);
    expect(await failureOf(service.retry(runId, { triggeredBy: by }))).to.be.instanceOf(RunNotFound);
    expect((await service.listRuns()).items).to.deep.eq([]);
    // globex's own manual run lands on globex's instance, never on acme's
    const { runId: globexRunId } = await service.runNow('close-day', { triggeredBy: by });
    expect((await RunModel.where('Id', globexRunId).first()).Tenant).to.eq('globex');

    testTenancy.visibility = NONE;
    const { runId: globalRunId } = await service.runNow('nightly', { triggeredBy: by });
    const page = await service.listRuns();
    expect(page.items.map((r) => r.id)).to.deep.eq([globalRunId]);
    expect(page.total).to.eq(1);
    expect(await failureOf(service.getRun(runId))).to.be.instanceOf(RunNotFound);
    expect(await failureOf(service.cancel(runId, { triggeredBy: by }))).to.be.instanceOf(RunNotFound);
    expect(await failureOf(service.retry(runId, { triggeredBy: by }))).to.be.instanceOf(RunNotFound);
    expect(await failureOf(service.subscribe({ runId }, () => undefined))).to.be.instanceOf(RunNotFound);

    testTenancy.visibility = ALL;
    expect((await service.listRuns()).items.map((r) => r.tenant ?? '-')).to.have.members(['acme', 'globex', '-']);
    expect((await service.getRun(runId)).tenant).to.eq('acme');
  });

  it('shows error groups and schedule streams of per-tenant schedules across all tenants only', async () => {
    await errorGroup('close-day', 'f1');
    await errorGroup('nightly', 'f2');

    testTenancy.visibility = inTenant('globex');
    expect(await service.listErrors()).to.deep.eq([]);
    expect(await failureOf(service.setErrorStatus('f1', 'resolved', { triggeredBy: by }))).to.be.instanceOf(
      ErrorGroupNotFound,
    );
    expect(await failureOf(service.subscribe({ schedule: 'close-day' }, () => undefined))).to.be.instanceOf(
      SchedulerScopeRefused,
    );

    testTenancy.visibility = NONE;
    expect((await service.listErrors()).map((g) => g.fingerprint)).to.deep.eq(['f2']);
    expect(await failureOf(service.setErrorStatus('f1', 'resolved', { triggeredBy: by }))).to.be.instanceOf(
      ErrorGroupNotFound,
    );
    expect(await failureOf(service.subscribe({ schedule: 'close-day' }, () => undefined))).to.be.instanceOf(
      SchedulerScopeRefused,
    );
    expect((await service.setErrorStatus('f2', 'resolved', { triggeredBy: by })).status).to.eq('resolved');

    testTenancy.visibility = ALL;
    expect((await service.listErrors()).map((g) => g.fingerprint)).to.have.members(['f1', 'f2']);
    expect((await service.setErrorStatus('f1', 'resolved', { triggeredBy: by })).status).to.eq('resolved');
    const unsubscribe = await service.subscribe({ schedule: 'close-day' }, () => undefined);
    unsubscribe();
  });

  it('prunes orphaned instances of tenants across all tenants only (BET7-E-R3)', async () => {
    await ScheduleModel.update({ Orphaned: true }).where({ Name: 'close-day', Tenant: 'acme' });
    await scheduleRowOf('gone', '', { Orphaned: true });

    testTenancy.visibility = inTenant('acme');
    expect(await failureOf(service.prune({ triggeredBy: by }))).to.be.instanceOf(SchedulerScopeRefused);

    testTenancy.visibility = NONE;
    expect((await service.prune({ triggeredBy: by })).orphanedSchedules).to.eq(1);
    expect(await instanceRow('acme')).to.not.eq(undefined);

    testTenancy.visibility = ALL;
    expect((await service.prune({ triggeredBy: by })).orphanedSchedules).to.eq(1);
    expect(await instanceRow('acme')).to.eq(undefined);
  });

  it("runs an inline body as a run of the caller's instance", async () => {
    testTenancy.visibility = inTenant('acme');

    expect(await service.runInline('close-day', () => Promise.resolve('inline'))).to.eq('inline');
    expect((await RunModel.where({ Schedule: 'close-day', Tenant: 'acme' }).first()).Status).to.eq('succeeded');
  });

  it('ends a command the scope cannot make with exit code 5 and the reason', async () => {
    const out = captureConsole();
    try {
      await (await DI.resolve(SchedulerPauseCommand)).execute('close-day', { json: true });
      expect(process.exitCode).to.eq(5);
      expect(out.json<{ error: { code: string; message: string } }>().error).to.deep.eq({
        code: 'tenant-scope',
        message: "schedule 'close-day' runs once per tenant; address one tenant's instance (CLI: --tenant <id>)",
      });

      process.exitCode = 0;
      testTenancy.visibility = inTenant('acme');
      await (await DI.resolve(SchedulerPruneCommand)).execute({});
      expect(process.exitCode).to.eq(5);
      expect(out.errors.join('\n')).to.contain('prune deletes rows of every tenant');
    } finally {
      out.restore();
      process.exitCode = 0;
    }
  });
});

describe('the scheduler service of an application without tenants', () => {
  let service: SchedulerService;

  beforeEach(async () => {
    defineSchedule(Quick, 'nightly', { every: '1h' });
    await bootTestEnv();
    service = await DI.resolve(SchedulerService);
  });

  afterEach(() => {
    resetTestTenancy();
    undefineSchedule('nightly');
  });

  it('answers with the default port what it answers across all tenants', async () => {
    testTenancy.visibility = new NoScheduleTenancy().visibility();
    const { runId } = await service.runNow('nightly', { triggeredBy: by });
    await errorGroup('nightly', 'f2');
    const answers = async () => ({
      schedules: ours(await service.listSchedules()).map((s) => s.name),
      runs: (await service.listRuns()).items.map((r) => r.id),
      total: (await service.listRuns()).total,
      run: (await service.getRun(runId)).id,
      errors: (await service.listErrors()).map((g) => g.fingerprint),
    });

    const byDefault = await answers();
    testTenancy.visibility = ALL;
    expect(byDefault).to.deep.eq(await answers());
    expect(byDefault).to.deep.eq({ schedules: ['nightly'], runs: [runId], total: 1, run: runId, errors: ['f2'] });

    testTenancy.visibility = new NoScheduleTenancy().visibility();
    expect(await service.cancel(runId, { triggeredBy: by })).to.include({ status: 'aborted', reason: 'cancelled' });
  });
});
