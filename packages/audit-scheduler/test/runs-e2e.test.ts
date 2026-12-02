import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import 'mocha';
import { audit } from '@spinajs/audit';
import type { AuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import { RunModel, ScheduledTask, Scheduler, SchedulerService, SchedulerSignals, defineSchedule, undefineSchedule } from '@spinajs/scheduler';
import type { FakeClock, TriggeredBy } from '@spinajs/scheduler';

import { bootSchedulerWithAudit } from './support/env.js';

const by: TriggeredBy = { kind: 'user', id: '7', name: 'anna' };
const NAMES = ['close-day', 'audit.ship'];

// Unique class name: DI shares instances by class name across the test files of one mocha process.
class AuditSchedulerRunsQuick extends ScheduledTask {
  public execute(): Promise<number> {
    return Promise.resolve(1);
  }
}

const dataOf = (e: AuditEvent): Readonly<Record<string, unknown>> => e.data;
const history = async (schedule: string): Promise<readonly AuditEvent[]> => {
  await audit().flush();
  return audit().trail('ops').of({ type: 'schedule', id: schedule });
};

describe('scheduler run outcomes in the audit trail', function () {
  this.timeout(20000);

  let clock: FakeClock;
  let s: Scheduler;

  const boot = async (scheduler: Record<string, unknown> = {}): Promise<void> => {
    ({ clock } = await bootSchedulerWithAudit(scheduler));
    s = await DI.resolve(Scheduler, [{ replicaId: 'r1', autoStart: false }]);
    MemoryAuditStore.clear();
  };
  const tick = async (): Promise<void> => {
    await s.tickOnce();
    await s.idle();
    await DI.resolve(SchedulerSignals).drain();
    await audit().flush();
  };

  beforeEach(() => {
    defineSchedule(AuditSchedulerRunsQuick, 'close-day', { every: '1m' });
  });

  afterEach(async () => {
    NAMES.forEach(undefineSchedule);
    await DI.dispose();
  });

  it('records a scheduled run that succeeded, with the unattended principal as the actor', async () => {
    await boot();
    clock.set('2026-01-05T10:01:00Z');

    await tick();

    const [row] = await RunModel.where('Schedule', 'close-day');
    const events = await history('close-day');
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome]),
      [['scheduler.run.finished', 'ok']],
    );
    assert.strictEqual(dataOf(events[0]).trigger, 'schedule');
    assert.strictEqual(dataOf(events[0]).runId, row.Id);
    assert.strictEqual(events[0].actor, principalKey(UNATTENDED));
  });

  it("lists a user's manual run and its outcome; the scheduler is the run's actor, the user its triggeredBy", async () => {
    await boot();
    const service = await DI.resolve(SchedulerService);
    const als = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

    await als.run({ Principal: { type: 'user', id: '7' } }, () => service.runNow('close-day', { triggeredBy: by }));
    await tick();

    const events = await history('close-day');
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.actor]),
      [
        ['scheduler.action.run', principalKey({ type: 'user', id: '7' })],
        ['scheduler.run.finished', principalKey(UNATTENDED)],
      ],
    );
    assert.deepStrictEqual(dataOf(events[1]).triggeredBy, by);
  });

  it("records a run cancelled inside a user's request with the unattended principal, the cancel with the user", async () => {
    await boot();
    const service = await DI.resolve(SchedulerService);
    const als = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;
    const { runId } = await service.runNow('close-day', { triggeredBy: by });

    // The cancel ends the queued run itself, so the listener is told inside this request store.
    await als.run({ Principal: { type: 'user', id: '7' } }, () => service.cancel(runId, { triggeredBy: by }));
    await DI.resolve(SchedulerSignals).drain();

    const events = await history('close-day');
    const cancel = events.find((e) => e.action === 'scheduler.action.cancel');
    const ended = events.find((e) => e.action === 'scheduler.run.finished');
    assert.ok(cancel && ended);
    assert.strictEqual(cancel.actor, principalKey({ type: 'user', id: '7' }));
    assert.strictEqual(ended.actor, principalKey(UNATTENDED));
    assert.deepStrictEqual([dataOf(ended).runId, dataOf(ended).status, dataOf(ended).reason], [runId, 'aborted', 'cancelled']);
  });

  it('records started before finished when runs.events lists both', async () => {
    await boot({ runs: { events: ['started', 'finished'] } });
    clock.set('2026-01-05T10:01:00Z');

    await tick();

    assert.deepStrictEqual(
      (await history('close-day')).map((e) => e.action),
      ['scheduler.run.started', 'scheduler.run.finished'],
    );
  });

  it("records no run of the audit package's own schedules", async () => {
    defineSchedule(AuditSchedulerRunsQuick, 'audit.ship', { every: '1m' });
    await boot();
    clock.set('2026-01-05T10:01:00Z');

    await tick();

    assert.strictEqual((await RunModel.where('Schedule', 'audit.ship')).length, 1);
    assert.deepStrictEqual(await history('audit.ship'), []);
    assert.deepStrictEqual(
      (await history('close-day')).map((e) => e.action),
      ['scheduler.run.finished'],
    );
  });
});
