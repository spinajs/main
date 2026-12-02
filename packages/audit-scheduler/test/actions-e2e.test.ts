import assert from 'node:assert/strict';
import 'mocha';
import { audit } from '@spinajs/audit';
import type { AuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { ScheduleModel, ScheduleNotFound, ScheduledTask, SchedulerService, defineSchedule, undefineSchedule } from '@spinajs/scheduler';
import type { TriggeredBy } from '@spinajs/scheduler';

import { bootSchedulerWithAudit } from './support/env.js';

const by: TriggeredBy = { kind: 'user', id: '7', name: 'anna' };

// Unique class name: DI shares instances by class name across the test files of one mocha process.
class AuditSchedulerQuick extends ScheduledTask {
  public execute(): Promise<number> {
    return Promise.resolve(1);
  }
}

const dataOf = (e: AuditEvent): Readonly<Record<string, unknown>> => e.data;

async function recorded(): Promise<readonly AuditEvent[]> {
  await audit().flush();
  return MemoryAuditStore.events('ops');
}

describe('scheduler operator actions in the audit trail', function () {
  this.timeout(20000);

  let service: SchedulerService;

  beforeEach(async () => {
    defineSchedule(AuditSchedulerQuick, 'close-day', { every: '1m' });
    await bootSchedulerWithAudit();
    service = await DI.resolve(SchedulerService);
    MemoryAuditStore.clear();
  });

  afterEach(async () => {
    undefineSchedule('close-day');
    await DI.dispose();
  });

  it('records a pause with the schedule as the subject, and the schedule is paused', async () => {
    await service.pause('close-day', { triggeredBy: by });

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome, e.subject]),
      [['scheduler.action.pause', 'ok', { type: 'schedule', id: 'close-day' }]],
    );
    assert.deepStrictEqual(dataOf(events[0]).request, { schedule: 'close-day', hard: false });
    const row = await ScheduleModel.where('Name', 'close-day').first();
    assert.strictEqual(row?.Paused, true);
  });

  it('records a pause of an unknown schedule as failed', async () => {
    await assert.rejects(service.pause('missing', { triggeredBy: by }), ScheduleNotFound);

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome, e.subject, dataOf(e).error]),
      [['scheduler.action.pause', 'failed', { type: 'schedule', id: 'missing' }, 'ScheduleNotFound']],
    );
  });

  it('records a run with the id of the run it queued', async () => {
    const { runId } = await service.runNow('close-day', { triggeredBy: by });

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => e.action),
      ['scheduler.action.run'],
    );
    assert.strictEqual((dataOf(events[0]).result as { runId?: unknown }).runId, runId);
  });

  it("lists a schedule's actions in order through the trail's subject index", async () => {
    await service.pause('close-day', { triggeredBy: by });
    await service.runNow('close-day', { triggeredBy: by });
    await audit().flush();

    const history = await audit().trail('ops').of({ type: 'schedule', id: 'close-day' });

    assert.deepStrictEqual(
      history.map((e) => e.action),
      ['scheduler.action.pause', 'scheduler.action.run'],
    );
  });
});
