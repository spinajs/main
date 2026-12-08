import assert from 'node:assert/strict';
import 'mocha';
import { audit } from '@spinajs/audit';
import type { AuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { ScheduleModel, ScheduleNotFound, ScheduledTask, SchedulerActionHook, SchedulerService, defineSchedule, undefineSchedule } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo, TriggeredBy } from '@spinajs/scheduler';

import { bootSchedulerWithAudit } from './support/env.js';

const by: TriggeredBy = { kind: 'user', id: '7', name: 'anna' };

// Unique class name: DI shares instances by class name across the test files of one mocha process.
class AuditSchedulerQuick extends ScheduledTask {
  public execute(): Promise<number> {
    return Promise.resolve(1);
  }
}

let appHook: 'off' | 'refuse' | 'swallow' = 'off';
let swallowed: unknown;

// An application hook of the default order, inside the recorder. Unique class name, as above.
class AuditSchedulerAppProbeHook extends SchedulerActionHook {
  public async aroundAction(_info: SchedulerActionInfo, next: () => Promise<SchedulerActionDetails>): Promise<SchedulerActionDetails> {
    if (appHook === 'refuse') throw new Forbidden('not for you');
    if (appHook === 'off') return next();
    try {
      return await next();
    } catch (error) {
      swallowed = error;
      return {};
    }
  }
}
DI.register(AuditSchedulerAppProbeHook).as(SchedulerActionHook);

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
    appHook = 'off';
    swallowed = undefined;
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

  it('records a resume with the schedule as the subject and whether a pause was lifted, and the schedule runs again', async () => {
    await service.pause('close-day', { triggeredBy: by });
    await audit().flush();
    MemoryAuditStore.clear();

    await service.resume('close-day', { triggeredBy: by });

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome, e.subject]),
      [['scheduler.action.resume', 'ok', { type: 'schedule', id: 'close-day' }]],
    );
    assert.deepStrictEqual(dataOf(events[0]).request, { schedule: 'close-day' });
    assert.deepStrictEqual(dataOf(events[0]).result, { resumed: true, tenant: null });
    assert.strictEqual((await ScheduleModel.where('Name', 'close-day').first())?.Paused, false);
  });

  it('records a prune with the number of orphaned schedules it deleted, and the orphaned row is gone', async () => {
    const row = { Definition: {}, DefinitionHash: 'h', NextRunAt: null, Paused: false, HardPaused: false };
    await ScheduleModel.create({ Name: 'gone', Tenant: '', ...row, ConsecutiveFailures: 0, Orphaned: true, UpdatedAt: 0 });

    const result = await service.prune({ triggeredBy: by });

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome, e.subject]),
      [['scheduler.action.prune', 'ok', undefined]],
    );
    assert.strictEqual(result.orphanedSchedules, 1);
    assert.deepStrictEqual(dataOf(events[0]).result, { ...result });
    assert.deepStrictEqual(await ScheduleModel.where('Name', 'gone'), []);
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

  it('records an action an application hook refuses with Forbidden as denied, and the schedule is not paused', async () => {
    appHook = 'refuse';

    await assert.rejects(service.pause('close-day', { triggeredBy: by }), Forbidden);

    assert.deepStrictEqual(
      (await recorded()).map((e) => [e.action, e.outcome, dataOf(e).error]),
      [['scheduler.action.pause', 'denied', 'Forbidden']],
    );
    const row = await ScheduleModel.where('Name', 'close-day').first();
    assert.notStrictEqual(row?.Paused, true);
  });

  it('records an action whose error an application hook swallows as failed, and the caller gets that error', async () => {
    appHook = 'swallow';

    const thrown: unknown = await service.pause('missing', { triggeredBy: by }).then(
      () => undefined,
      (err: unknown) => err,
    );

    assert.ok(swallowed instanceof ScheduleNotFound);
    assert.strictEqual(thrown, swallowed);
    assert.deepStrictEqual(
      (await recorded()).map((e) => [e.action, e.outcome, dataOf(e).error]),
      [['scheduler.action.pause', 'failed', 'ScheduleNotFound']],
    );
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
