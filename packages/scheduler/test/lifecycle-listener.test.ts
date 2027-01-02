import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import type { Log } from '@spinajs/log-common';
import {
  defineSchedule,
  FakeClock,
  RunModel,
  runSnapshot,
  Scheduler,
  SchedulerLifecycleListener,
  SchedulerService,
  SchedulerSignals,
  ScheduledTask,
  ScheduleModel,
  TriggeredBy,
  undefineSchedule,
} from '../src/index.js';
import type { SchedulerLifecycleEvent, ScheduleRunSnapshot } from '../src/index.js';
import { bootTestEnv } from './support/env.js';
import { getRun, queuedRun } from './support/fixtures.js';
import { resetTestTenancy, testTenancy } from './support/tenancy.js';

type Mode = 'off' | 'record' | 'throw' | 'hang' | 'tamper';
let mode: Mode = 'off';
const first: SchedulerLifecycleEvent[] = [];
const second: SchedulerLifecycleEvent[] = [];
/** One entry per write a tampering listener attempted: whether it took effect. */
const tampered: boolean[] = [];

class FirstListener extends SchedulerLifecycleListener {
  public on(event: SchedulerLifecycleEvent): Promise<void> {
    if (mode === 'off') return Promise.resolve();
    first.push(event);
    if (mode === 'tamper') {
      tampered.push(Reflect.set(event, 'type', 'tampered'));
      if ('error' in event && event.error) tampered.push(Reflect.set(event.error, 'message', 'tampered'));
    }
    if (mode === 'throw') return Promise.reject(new Error('listener failed'));
    if (mode === 'hang') return new Promise<void>(() => undefined);
    return Promise.resolve();
  }
}

class SecondListener extends SchedulerLifecycleListener {
  public on(event: SchedulerLifecycleEvent): Promise<void> {
    if (mode !== 'off') second.push(event);
    return Promise.resolve();
  }
}

DI.register(FirstListener).as(SchedulerLifecycleListener);
DI.register(SecondListener).as(SchedulerLifecycleListener);

class LcQuick extends ScheduledTask {
  public execute(): Promise<string> {
    return Promise.resolve('done');
  }
}
class LcAlwaysFails extends ScheduledTask {
  public execute(): Promise<never> {
    return Promise.reject(new Error('always'));
  }
}

const NAMES = ['minutely', 'lc-retried', 'lc-fragile'];
const by: TriggeredBy = { kind: 'user', id: '7', name: 'anna' };
const types = (events: SchedulerLifecycleEvent[]) => events.map((e) => e.type);
const runOf = (event: SchedulerLifecycleEvent): ScheduleRunSnapshot => {
  if (event.type === 'schedule.paused') throw new Error('a schedule.paused event has no run');
  return event.run;
};
const signalsLog = (signals: SchedulerSignals): Log => Reflect.get(signals, 'Log') as Log;

describe('SchedulerLifecycleListener', () => {
  let clock: FakeClock;
  let s: Scheduler;
  const tick = async () => {
    await s.tickOnce();
    await s.idle();
    await DI.resolve(SchedulerSignals).drain();
  };

  beforeEach(async () => {
    mode = 'record';
    first.length = 0;
    second.length = 0;
    tampered.length = 0;
    defineSchedule(LcQuick, 'minutely', { every: '1m' });
    defineSchedule(LcAlwaysFails, 'lc-retried', { manual: true, retry: { attempts: 2, delay: '1m' } });
    defineSchedule(LcAlwaysFails, 'lc-fragile', { manual: true, pauseAfterFailures: 1 });
    ({ clock } = await bootTestEnv({ now: '2026-01-05T10:00:30Z' }));
    s = await DI.resolve(Scheduler, [{ replicaId: 'r1', autoStart: false }]);
  });
  afterEach(() => {
    mode = 'off';
    sinon.restore();
    NAMES.forEach(undefineSchedule);
  });

  it('tells a scheduled run that succeeds: started, then finished', async () => {
    clock.set('2026-01-05T10:01:00Z');
    await tick();
    const [row] = await RunModel.where('Schedule', 'minutely');
    expect(types(first)).to.deep.eq(['run.started', 'run.finished']);
    const finished = first[1];
    if (finished.type !== 'run.finished') throw new Error('expected run.finished');
    expect(finished).to.include({ status: 'succeeded', error: null, countsAsFailure: false });
    expect(finished.durationMs).to.be.a('number');
    const expected = {
      runId: row.Id,
      schedule: 'minutely',
      tenant: null,
      trigger: 'schedule',
      triggeredBy: null,
      attempt: 1,
      parentRunId: null,
      scheduledAt: row.ScheduledAt,
      startedAt: row.StartedAt,
      reason: null,
    };
    for (const event of first) {
      expect(runOf(event)).to.deep.eq(expected);
      expect(Object.isFrozen(runOf(event))).to.eq(true);
    }
  });

  it('carries who triggered a manual run', async () => {
    const service = await DI.resolve(SchedulerService);
    await service.runNow('minutely', { triggeredBy: by });
    await tick();
    expect(types(first)).to.deep.eq(['run.started', 'run.finished']);
    for (const event of first) {
      const run = runOf(event);
      expect(run.trigger).to.eq('manual');
      expect(run.triggeredBy).to.deep.eq(by);
      expect(Object.isFrozen(run.triggeredBy)).to.eq(true);
    }
  });

  it("snapshots a frozen copy of who triggered the run and leaves the model's own object alone", async () => {
    const run = await getRun((await queuedRun('minutely', clock.now(), { TriggeredBy: { ...by } })).Id);
    const snapshot = runSnapshot(run);
    expect(snapshot.triggeredBy).to.deep.eq(by);
    expect(snapshot.triggeredBy).to.not.equal(run.TriggeredBy);
    expect(Object.isFrozen(snapshot.triggeredBy)).to.eq(true);
    expect(Object.isFrozen(run.TriggeredBy)).to.eq(false);
  });

  it('tells a retry and the attempt that ends the run dead', async () => {
    const run = await queuedRun('lc-retried', clock.now(), { MaxAttempts: 2 });
    await tick();
    expect(types(first)).to.deep.eq(['run.started', 'run.retrying']);
    const retrying = first[1];
    if (retrying.type !== 'run.retrying') throw new Error('expected run.retrying');
    expect(retrying.nextAttemptAt).to.be.a('number');
    expect(retrying.error?.name).to.eq('Error');
    clock.set(retrying.nextAttemptAt);
    await tick();
    // the clock passed 10:01, so `minutely` ran in the same tick
    const ofRun = first.filter((e) => runOf(e).runId === run.Id);
    expect(types(ofRun)).to.deep.eq(['run.started', 'run.retrying', 'run.started', 'run.finished']);
    expect(runOf(ofRun[2])).to.include({ attempt: 2 });
    expect(ofRun[3]).to.include({ status: 'dead', countsAsFailure: true });
  });

  it('tells a schedule paused by its failures after the run that paused it', async () => {
    await queuedRun('lc-fragile', clock.now());
    await tick();
    expect(types(first)).to.deep.eq(['run.started', 'run.finished', 'schedule.paused']);
    expect(first[2]).to.deep.eq({
      type: 'schedule.paused',
      schedule: 'lc-fragile',
      tenant: null,
      consecutiveFailures: 1,
    });
  });

  it('names the tenant of the instance its failures paused', async () => {
    await ScheduleModel.create({
      Name: 'lc-fragile',
      Tenant: 'acme',
      Definition: {},
      DefinitionHash: 'h',
      NextRunAt: null,
      Paused: false,
      HardPaused: false,
      ConsecutiveFailures: 0,
      Orphaned: false,
      UpdatedAt: clock.now(),
    });
    await queuedRun('lc-fragile', clock.now(), { Tenant: 'acme' });
    await tick();
    const paused = first.filter((e) => e.type === 'schedule.paused');
    expect(paused).to.deep.eq([
      { type: 'schedule.paused', schedule: 'lc-fragile', tenant: 'acme', consecutiveFailures: 1 },
    ]);
    expect(await ScheduleModel.where({ Name: 'lc-fragile', Tenant: 'acme' }).first()).to.include({ Paused: true });
  });

  it('tells only the end of a run that never started', async () => {
    const run = await queuedRun('minutely', clock.now());
    await (await DI.resolve(SchedulerService)).cancel(run.Id, { triggeredBy: by });
    await DI.resolve(SchedulerSignals).drain();
    expect(types(first)).to.deep.eq(['run.finished']);
    expect(first[0]).to.include({ status: 'aborted', durationMs: null });
    expect(runOf(first[0]).reason).to.eq('cancelled');
  });

  it("carries the tenant of the run's instance", async () => {
    const run = await queuedRun('minutely', clock.now(), { Tenant: 'acme' });
    // with no tenant scope a tenant's run is not found (TC-Q1 = B): the operator cancels it across all tenants
    testTenancy.visibility = { kind: 'all' };
    try {
      await (await DI.resolve(SchedulerService)).cancel(run.Id, { triggeredBy: by });
    } finally {
      resetTestTenancy();
    }
    await DI.resolve(SchedulerSignals).drain();
    expect(runOf(first[0]).tenant).to.eq('acme');
  });

  it('logs a listener that throws and still tells the next one', async () => {
    mode = 'throw';
    const warn = sinon.stub(signalsLog(DI.resolve(SchedulerSignals)), 'warn');
    const run = await queuedRun('minutely', clock.now());
    await tick();
    expect((await getRun(run.Id)).Status).to.eq('succeeded');
    expect(types(second)).to.deep.eq(['run.started', 'run.finished']);
    const messages = warn.args.map((args) => args.map(String).join(' '));
    expect(messages.some((m) => m.includes('FirstListener') && m.includes('run.started'))).to.eq(true);
  });

  it('hands every listener a frozen event with a frozen copy of the error the queue events carry', async () => {
    mode = 'tamper';
    const finished = sinon.spy(SchedulerSignals.prototype, 'runFinished');
    await queuedRun('lc-fragile', clock.now());
    await tick();
    expect(types(second)).to.deep.eq(['run.started', 'run.finished', 'schedule.paused']);
    expect(tampered).to.deep.eq([false, false, false, false]);
    const ended = second[1];
    if (ended.type !== 'run.finished') throw new Error('expected run.finished');
    expect(ended.error).to.include({ name: 'Error', message: 'always' });
    expect(Object.isFrozen(ended.error)).to.eq(true);
    const sent = finished.firstCall.args[1].error;
    expect(ended.error).to.deep.eq(sent);
    expect(ended.error).to.not.equal(sent);
    expect(Object.isFrozen(sent)).to.eq(false);
  });

  it('never makes the run wait for a listener', async () => {
    mode = 'hang';
    const run = await queuedRun('minutely', clock.now());
    await s.tickOnce();
    await s.idle();
    expect((await getRun(run.Id)).Status).to.eq('succeeded');
    const started = Date.now();
    await DI.resolve(SchedulerSignals).drain(50);
    expect(Date.now() - started).to.be.below(500);
  });

  it('drops events beyond maxPending deliveries in flight and warns once', async () => {
    const signals = DI.resolve(SchedulerSignals);
    Reflect.set(signals, 'maxPending', 1);
    const warn = sinon.stub(signalsLog(signals), 'warn');
    mode = 'hang';
    await queuedRun('minutely', clock.now());
    await queuedRun('minutely', clock.now(), { Forced: true });
    await s.tickOnce();
    await s.idle();
    expect(signals.droppedLifecycleEvents).to.be.at.least(1);
    const messages = warn.args.map((args) => args.map(String).join(' '));
    expect(messages.filter((m) => m.includes('lifecycle events'))).to.have.length(1);
  });

  it('tells nothing a listener ignores', async () => {
    mode = 'off';
    const run = await queuedRun('minutely', clock.now());
    await tick();
    expect((await getRun(run.Id)).Status).to.eq('succeeded');
    expect(first).to.have.length(0);
  });
});
