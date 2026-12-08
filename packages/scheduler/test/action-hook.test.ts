import { expect } from 'chai';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Forbidden, InvalidOperation } from '@spinajs/exceptions';
import {
  defineSchedule,
  ErrorGroupModel,
  InvalidRunParams,
  RunConflict,
  RunModel,
  SchedulerActionHook,
  SchedulerService,
  ScheduledTask,
  ScheduleModel,
  ScheduleNotFound,
  undefineSchedule,
} from '../src/index.js';
import type { FakeClock, SchedulerActionDetails, SchedulerActionInfo, TriggeredBy } from '../src/index.js';
import { bootTestEnv, waitFor } from './support/env.js';
import { driveUntil, queuedRun } from './support/fixtures.js';
import { resetTestTenancy, testTenancy } from './support/tenancy.js';

chai.use(chaiAsPromised);

type Mode =
  | 'off'
  | 'observe'
  | 'refuse'
  | 'swallow'
  | 'twice'
  | 'sync-refuse'
  | 'concurrent'
  | 'swallow-error'
  | 'retry-after-error'
  | 'map-error';
let mode: Mode = 'off';
const calls: string[] = [];
const infos: SchedulerActionInfo[] = [];
const seen: SchedulerActionDetails[] = [];
const failures: unknown[] = [];
const swallowed: unknown[] = [];

// DI keeps a registration for the rest of the process: switched off, both probes only call next().
// DI caches instances by class name, so these names must differ from the probes of run-hook.test.ts.
class OuterActionProbe extends SchedulerActionHook {
  public override readonly order: number = -10;

  public async aroundAction(
    info: SchedulerActionInfo,
    next: () => Promise<SchedulerActionDetails>,
  ): Promise<SchedulerActionDetails> {
    if (mode === 'off') return next();
    calls.push(`outer> ${info.action}`);
    try {
      return await next();
    } catch (error) {
      failures.push(error);
      throw error;
    } finally {
      calls.push(`outer< ${info.action}`);
    }
  }
}

class InnerActionProbe extends SchedulerActionHook {
  public async aroundAction(
    info: SchedulerActionInfo,
    next: () => Promise<SchedulerActionDetails>,
  ): Promise<SchedulerActionDetails> {
    if (mode === 'off') return next();
    calls.push(`inner> ${info.action}`);
    infos.push(info);
    if (mode === 'refuse') throw new Forbidden('not you');
    if (mode === 'swallow') return {};
    if (mode === 'sync-refuse') {
      return next().catch((error: unknown) => {
        calls.push('inner caught');
        throw error;
      });
    }
    if (mode === 'concurrent') {
      const settled = await Promise.allSettled([next(), next()]);
      const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (rejected) throw rejected.reason;
      return {};
    }
    if (mode === 'swallow-error') {
      try {
        return await next();
      } catch (error) {
        swallowed.push(error);
        return {};
      }
    }
    if (mode === 'retry-after-error') {
      try {
        return await next();
      } catch (error) {
        swallowed.push(error);
        await RunModel.update({ Status: 'succeeded' }).where('Schedule', 'minutely');
        return next();
      }
    }
    if (mode === 'map-error') {
      return next().catch(() => {
        throw new Forbidden('mapped');
      });
    }
    const details = await next();
    seen.push(details);
    return mode === 'twice' ? next() : details;
  }
}

/** Written without `async`: its throw is synchronous. */
class SyncThrowActionProbe extends SchedulerActionHook {
  public override readonly order: number = 10;

  public aroundAction(_info: SchedulerActionInfo, next: () => Promise<SchedulerActionDetails>) {
    if (mode === 'sync-refuse') throw new Forbidden('not now');
    return next();
  }
}

DI.register(InnerActionProbe).as(SchedulerActionHook);
DI.register(OuterActionProbe).as(SchedulerActionHook);
DI.register(SyncThrowActionProbe).as(SchedulerActionHook);

class ActionHookQuick extends ScheduledTask {
  public execute(): Promise<number> {
    return Promise.resolve(1);
  }
}

const by: TriggeredBy = { kind: 'user', id: '1' };
const paused = async (): Promise<boolean> => (await ScheduleModel.where('Name', 'minutely').first()).Paused;

describe('SchedulerActionHook', () => {
  let clock: FakeClock;
  let service: SchedulerService;

  beforeEach(async () => {
    calls.length = 0;
    infos.length = 0;
    seen.length = 0;
    failures.length = 0;
    swallowed.length = 0;
    mode = 'observe';
    defineSchedule(ActionHookQuick, 'minutely', { every: '1m' });
    ({ clock } = await bootTestEnv({ now: '2026-01-05T10:00:30Z' }));
    service = await DI.resolve(SchedulerService);
  });
  afterEach(() => {
    undefineSchedule('minutely');
  });
  after(() => {
    mode = 'off';
  });

  it('wraps an action in every hook, outermost first, and hands them who asked for what and what was done', async () => {
    const info = await service.pause('minutely', { triggeredBy: by });

    expect(calls).to.deep.eq(['outer> pause', 'inner> pause', 'outer< pause']);
    expect(infos[0]).to.deep.eq({ action: 'pause', triggeredBy: by, request: { schedule: 'minutely', hard: false } });
    expect(seen[0]).to.deep.eq({ tenant: null });
    expect(info.paused).to.eq(true);
  });

  it('freezes the info and the details, and copies the caller triggeredBy', async () => {
    const caller: TriggeredBy = { kind: 'user', id: '1' };
    await service.pause('minutely', { triggeredBy: caller });
    caller.id = '2';

    expect(Object.isFrozen(infos[0])).to.eq(true);
    expect(Object.isFrozen(infos[0].triggeredBy)).to.eq(true);
    expect(Object.isFrozen(infos[0].request)).to.eq(true);
    expect(Object.isFrozen(seen[0])).to.eq(true);
    expect(infos[0].triggeredBy).to.deep.eq({ kind: 'user', id: '1' });
  });

  describe('action records', () => {
    it('runNow', async () => {
      const { runId } = await service.runNow('minutely', { triggeredBy: by });

      expect(infos[0].action).to.eq('run');
      expect(infos[0].request).to.deep.eq({ schedule: 'minutely', force: false, params: null });
      expect(seen[0]).to.deep.eq({ runId, forced: false, tenant: null });
    });

    it('cancel', async () => {
      const run = await queuedRun('minutely', clock.now());
      await service.cancel(run.Id, { triggeredBy: by });

      expect(infos[0].action).to.eq('cancel');
      expect(infos[0].request).to.deep.eq({ runId: run.Id });
      expect(seen[0]).to.deep.eq({ schedule: 'minutely', tenant: null, status: 'queued' });
    });

    it('retry', async () => {
      const now = clock.now();
      const failed = await queuedRun('minutely', now, { Status: 'failed', FinishedAt: now });
      const { runId } = await service.retry(failed.Id, { triggeredBy: by });

      expect(infos[0].action).to.eq('retry');
      expect(infos[0].request).to.deep.eq({ runId: failed.Id, fromStep: null, resume: null, params: null });
      expect(seen[0]).to.deep.eq({ schedule: 'minutely', tenant: null, retryRunId: runId, resumed: false });
    });

    it('retryFailed', async () => {
      const now = clock.now();
      const since = new Date(now - 60_000);
      await queuedRun('minutely', now - 2, { Status: 'failed', FinishedAt: now - 2 });
      await queuedRun('minutely', now - 1, { Status: 'failed', FinishedAt: now - 1 });
      const { runIds } = await service.retryFailed('minutely', since, { triggeredBy: by });

      expect(runIds).to.have.length(2);
      expect(infos[0].action).to.eq('retry-failed');
      expect(infos[0].request).to.deep.eq({ schedule: 'minutely', since: since.toISOString() });
      expect(seen[0]).to.deep.eq({ count: 2, runIds, tenant: null });
    });

    it('resume after a pause', async () => {
      await service.pause('minutely', { triggeredBy: by });
      await service.resume('minutely', { triggeredBy: by });

      expect(infos[1].action).to.eq('resume');
      expect(infos[1].request).to.deep.eq({ schedule: 'minutely' });
      expect(seen[1]).to.deep.eq({ resumed: true, tenant: null });
    });

    it('resume without a pause', async () => {
      await service.resume('minutely', { triggeredBy: by });

      expect(seen[0]).to.deep.eq({ resumed: false, tenant: null });
    });

    it('setErrorStatus', async () => {
      const now = clock.now();
      await ErrorGroupModel.create({
        Schedule: 'minutely',
        Fingerprint: 'fp1',
        Name: 'Error',
        SampleMessage: 'x',
        Count: 1,
        FirstSeen: now,
        LastSeen: now,
        Status: 'open',
      });
      await service.setErrorStatus('fp1', 'resolved', { triggeredBy: by });

      expect(infos[0].action).to.eq('error-status');
      expect(infos[0].request).to.deep.eq({ fingerprint: 'fp1', status: 'resolved' });
      expect(seen[0]).to.deep.eq({ schedule: 'minutely' });
    });

    it("names the tenant of the instance a run, pause, resume and retry-failed addressed", async () => {
      defineSchedule(ActionHookQuick, 'close-day', { every: '1m', tenancy: 'each' });
      ({ clock } = await bootTestEnv({ now: '2026-01-05T10:00:30Z' }));
      service = await DI.resolve(SchedulerService);
      await ScheduleModel.create({ Name: 'close-day', Tenant: 'acme', Definition: {}, DefinitionHash: 'h', NextRunAt: null, Paused: false, HardPaused: false, ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: 0 });
      testTenancy.visibility = { kind: 'tenant', id: 'acme' };
      try {
        const { runId } = await service.runNow('close-day', { triggeredBy: by });
        await service.pause('close-day', { triggeredBy: by });
        await service.resume('close-day', { triggeredBy: by });
        await service.retryFailed('close-day', new Date(clock.now() - 60_000), { triggeredBy: by });

        expect(seen).to.deep.eq([
          { runId, forced: false, tenant: 'acme' },
          { tenant: 'acme' },
          { resumed: true, tenant: 'acme' },
          { count: 0, runIds: [], tenant: 'acme' },
        ]);
      } finally {
        resetTestTenancy();
        undefineSchedule('close-day');
      }
    });

    it('prune', async () => {
      await service.prune({ triggeredBy: by });

      expect(infos[0].action).to.eq('prune');
      expect(infos[0].request).to.deep.eq({});
      expect(seen[0]).to.deep.eq({ orphanedSchedules: 0, runs: 0, logs: 0, errors: 0 });
    });
  });

  it('lets a hook refuse the action before anything changes', async () => {
    mode = 'refuse';
    const refused = service.pause('minutely', { triggeredBy: by });

    await expect(refused).to.be.rejectedWith(Forbidden, 'not you');
    expect(await paused()).to.eq(false);
    expect(failures).to.have.length(1);
    expect(failures[0]).to.be.instanceOf(Forbidden);
  });

  it('hands an outer hook the synchronous throw of a hook written without async as a rejection', async () => {
    mode = 'sync-refuse';

    await expect(service.pause('minutely', { triggeredBy: by })).to.be.rejectedWith(Forbidden, 'not now');
    expect(calls).to.include('inner caught');
    expect(await paused()).to.eq(false);
  });

  it('runs the checks of an action inside the hooks', async () => {
    const error: unknown = await service.pause('missing', { triggeredBy: by }).catch((e: unknown) => e);

    expect(error).to.be.instanceOf(ScheduleNotFound);
    expect(infos[0].request).to.deep.eq({ schedule: 'missing', hard: false });
    expect(failures[0]).to.eq(error);
  });

  it('checks an invalid since of retryFailed inside the hooks, as without them', async () => {
    const error: unknown = await service
      .retryFailed('minutely', new Date('x'), { triggeredBy: by })
      .catch((e: unknown) => e);

    expect(error).to.be.instanceOf(InvalidRunParams);
    expect(failures[0]).to.eq(error);

    mode = 'off';
    await expect(service.retryFailed('minutely', new Date('x'), { triggeredBy: by })).to.be.rejectedWith(
      InvalidRunParams,
    );
  });

  it('shows the hooks a run refused because another one is in progress', async () => {
    await queuedRun('minutely', clock.now());
    const error: unknown = await service.runNow('minutely', { triggeredBy: by }).catch((e: unknown) => e);

    expect(error).to.be.instanceOf(RunConflict);
    expect(failures[0]).to.eq(error);
  });

  it('fails an action a hook ended without running it, for the caller and every outer hook', async () => {
    mode = 'swallow';
    const error: unknown = await service.pause('minutely', { triggeredBy: by }).catch((e: unknown) => e);

    expect(error).to.be.instanceOf(InvalidOperation);
    expect(error).to.have.property('message').that.contains('without running it');
    expect(failures[0]).to.eq(error);
    expect(await paused()).to.eq(false);
  });

  it('fails a second next() after the action ran', async () => {
    mode = 'twice';

    await expect(service.pause('minutely', { triggeredBy: by })).to.be.rejectedWith(InvalidOperation, 'twice');
    expect(seen).to.have.length(1);
    expect(await paused()).to.eq(true);
  });

  it('runs the action once for two next() calls made at the same time', async () => {
    mode = 'concurrent';

    await expect(service.runNow('minutely', { triggeredBy: by })).to.be.rejectedWith(InvalidOperation, 'twice');
    expect(await RunModel.where('Schedule', 'minutely')).to.have.length(1);
  });

  it("hands the caller and every outer hook the action's own error when an inner hook swallowed it", async () => {
    mode = 'swallow-error';
    const error: unknown = await service.pause('missing', { triggeredBy: by }).catch((e: unknown) => e);

    expect(error).to.be.instanceOf(ScheduleNotFound);
    expect(error).to.eq(swallowed[0]);
    expect(failures[0]).to.eq(error);
  });

  it('lets a hook run a failed action again, and a success clears the failure', async () => {
    mode = 'retry-after-error';
    await queuedRun('minutely', clock.now());
    const { runId } = await service.runNow('minutely', { triggeredBy: by });

    expect(swallowed[0]).to.be.instanceOf(RunConflict);
    expect(failures).to.have.length(0);
    expect((await RunModel.where('Id', runId).first()).Status).to.eq('queued');
  });

  it('lets a hook map the error of an action to its own', async () => {
    mode = 'map-error';

    await expect(service.pause('missing', { triggeredBy: by })).to.be.rejectedWith(Forbidden, 'mapped');
    expect(failures[0]).to.be.instanceOf(Forbidden);
  });

  it('ends the hooks of runNow before its wait for the run', async () => {
    let settled = false;
    const pending = service.runNow('minutely', { triggeredBy: by, wait: { timeoutMs: 50 } });
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );

    await waitFor(() => calls.includes('outer< run'));
    expect(settled).to.eq(false);
    await driveUntil(clock, pending);
    expect((await pending).run).to.include({ status: 'queued' });
    expect(await RunModel.where('Schedule', 'minutely')).to.have.length(1);
  });

  it('changes nothing for a hook that only calls next()', async () => {
    mode = 'off';

    expect(await service.pause('minutely', { triggeredBy: by })).to.include({ paused: true });
    expect(infos).to.have.length(0);
  });
});
