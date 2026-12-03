import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import 'mocha';
import '@spinajs/log';
import { AuditConfigError, AuditWriteFailed, audit } from '@spinajs/audit';
import type { AuditEvent, AuditInput, AuditService } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import type { RunStatus, ScheduleRunSnapshot, SchedulerLifecycleEvent, StructuredError } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { SchedulerAuditRunRecorder } from '../src/index.js';

const TRAILS = {
  ops: { store: 'MemoryAuditStore', retry: { attempts: 1 } },
  strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
};
const appWith = (scheduler: Record<string, unknown>): Promise<TestApp> => createTestApp({ bootstrap: false, config: { audit: { trails: TRAILS, scheduler } } });

const run = (over: Partial<ScheduleRunSnapshot> = {}): ScheduleRunSnapshot => ({
  runId: 'r-1',
  schedule: 'import-rates',
  tenant: null,
  trigger: 'schedule',
  triggeredBy: null,
  attempt: 1,
  parentRunId: null,
  scheduledAt: Date.parse('2026-12-01T03:00:00Z'),
  startedAt: Date.parse('2026-12-01T03:00:40Z'),
  reason: null,
  ...over,
});
const failure: StructuredError = { name: 'HttpError', message: 'customer 42 not found', code: 503, step: 'fetch', attempt: 3, occurredAt: '2026-12-01T03:00:41.007Z' };
const finished = (status: RunStatus, over: Partial<ScheduleRunSnapshot> = {}, error: StructuredError | null = null, durationMs: number | null = 907): SchedulerLifecycleEvent => ({
  type: 'run.finished',
  run: run(over),
  status,
  durationMs,
  error,
  countsAsFailure: status !== 'succeeded',
});
const started: SchedulerLifecycleEvent = { type: 'run.started', run: run() };
const retrying: SchedulerLifecycleEvent = { type: 'run.retrying', run: run(), nextAttemptAt: Date.parse('2026-12-01T03:01:40Z'), error: failure };
const paused: SchedulerLifecycleEvent = { type: 'schedule.paused', schedule: 'import-rates', tenant: null, consecutiveFailures: 3 };

const isList = (input: AuditInput | readonly AuditInput[]): input is readonly AuditInput[] => Array.isArray(input);
const dataOf = (e: AuditEvent): Readonly<Record<string, unknown>> => e.data;

async function recorded(trail = 'ops'): Promise<readonly AuditEvent[]> {
  await audit().flush();
  return MemoryAuditStore.events(trail);
}

describe('SchedulerAuditRunRecorder', function () {
  this.timeout(20000);

  let app: TestApp | undefined;
  let recorder: SchedulerAuditRunRecorder;

  const boot = async (scheduler: Record<string, unknown>): Promise<void> => {
    app = await appWith(scheduler);
    recorder = await DI.resolve(SchedulerAuditRunRecorder);
  };
  const schedulesOf = async (): Promise<unknown[]> => (await recorded()).map((e) => e.subject?.id);

  beforeEach(() => MemoryAuditStore.clear());

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('records a run that succeeded as scheduler.run.finished, ok, with the schedule as the subject', async () => {
    await boot({ trail: 'ops' });

    await recorder.on(finished('succeeded'));

    const events = await recorded();
    assert.strictEqual(events.length, 1);
    const [event] = events;
    assert.deepStrictEqual([event.kind, event.action, event.outcome], ['action', 'scheduler.run.finished', 'ok']);
    assert.deepStrictEqual(event.subject, { type: 'schedule', id: 'import-rates' });
    assert.deepStrictEqual(event.data, {
      runId: 'r-1',
      tenant: null,
      trigger: 'schedule',
      attempt: 1,
      status: 'succeeded',
      scheduledAt: '2026-12-01T03:00:00.000Z',
      startedAt: '2026-12-01T03:00:40.000Z',
      durationMs: 907,
    });
  });

  it('records the unattended principal as the actor, whoever the request store of the caller names', async () => {
    await boot({ trail: 'ops' });
    const als = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

    await als.run({ Principal: { type: 'user', id: '7' }, ClientIp: '203.0.113.7' }, () => recorder.on(finished('succeeded')));

    const [event] = await recorded();
    assert.strictEqual(event.actor, principalKey(UNATTENDED));
    assert.strictEqual(event.origin, undefined);
  });

  it("records the error's name, code and step, never its message", async () => {
    await boot({ trail: 'ops' });

    await recorder.on(finished('dead', { attempt: 3 }, failure));

    const [event] = await recorded();
    assert.strictEqual(event.outcome, 'failed');
    assert.strictEqual(dataOf(event).status, 'dead');
    assert.deepStrictEqual(dataOf(event).error, { name: 'HttpError', code: 503, step: 'fetch' });
    assert.ok(!JSON.stringify(event).includes('customer 42'));
  });

  it('records succeeded and emitted as ok, every other end as failed', async () => {
    await boot({ trail: 'ops' });
    const statuses: RunStatus[] = ['succeeded', 'emitted', 'failed', 'dead', 'aborted', 'skipped', 'misfired'];

    for (const status of statuses) await recorder.on(finished(status));

    assert.deepStrictEqual(
      (await recorded()).map((e) => [dataOf(e).status, e.outcome]),
      [
        ['succeeded', 'ok'],
        ['emitted', 'ok'],
        ['failed', 'failed'],
        ['dead', 'failed'],
        ['aborted', 'failed'],
        ['skipped', 'failed'],
        ['misfired', 'failed'],
      ],
    );
  });

  it('records who triggered a manual run, its tenant and its parent run', async () => {
    await boot({ trail: 'ops' });
    const by = { kind: 'user', id: '7' } as const;

    await recorder.on(finished('succeeded', { trigger: 'manual', triggeredBy: by, tenant: 'acme', parentRunId: 'r-0', reason: null }));

    const data = dataOf((await recorded())[0]);
    assert.strictEqual(data.trigger, 'manual');
    assert.deepStrictEqual(data.triggeredBy, by);
    assert.strictEqual(data.tenant, 'acme');
    assert.strictEqual(data.parentRunId, 'r-0');
  });

  it('records the reason of an aborted run and leaves out the times it does not have', async () => {
    await boot({ trail: 'ops' });

    await recorder.on(finished('aborted', { reason: 'cancelled', startedAt: null }, null, null));

    const data = dataOf((await recorded())[0]);
    assert.strictEqual(data.reason, 'cancelled');
    assert.ok(!('startedAt' in data));
    assert.ok(!('durationMs' in data));
  });

  it('records started and retrying events only when audit.scheduler.runs.events lists them', async () => {
    await boot({ trail: 'ops' });
    await recorder.on(started);
    await recorder.on(retrying);
    assert.deepStrictEqual(await recorded(), []);
    await app?.dispose();

    await boot({ trail: 'ops', runs: { events: ['started', 'retrying', 'finished'] } });
    await recorder.on(started);
    await recorder.on(retrying);

    const events = await recorded();
    assert.deepStrictEqual(
      events.map((e) => [e.action, e.outcome]),
      [
        ['scheduler.run.started', 'attempt'],
        ['scheduler.run.retrying', 'failed'],
      ],
    );
    assert.strictEqual(dataOf(events[1]).nextAttemptAt, '2026-12-01T03:01:40.000Z');
    assert.deepStrictEqual(dataOf(events[1]).error, { name: 'HttpError', code: 503, step: 'fetch' });
  });

  it('records a schedule paused by its failures, unless runs.events leaves paused out', async () => {
    await boot({ trail: 'ops' });
    await recorder.on(paused);

    const [event] = await recorded();
    assert.deepStrictEqual([event.action, event.outcome, event.subject], ['scheduler.schedule.paused', 'ok', { type: 'schedule', id: 'import-rates' }]);
    assert.deepStrictEqual(event.data, { tenant: null, reason: 'failures', consecutiveFailures: 3 });
    await app?.dispose();
    MemoryAuditStore.clear();

    await boot({ trail: 'ops', runs: { events: ['finished'] } });
    await recorder.on(paused);
    assert.deepStrictEqual(await recorded(), []);
  });

  it("leaves out the audit package's own schedules by default, and records them with an empty exclude", async () => {
    await boot({ trail: 'ops' });
    await recorder.on(finished('succeeded', { schedule: 'audit.ship' }));
    await recorder.on(finished('succeeded', { schedule: 'scheduler-retention' }));
    assert.deepStrictEqual(await schedulesOf(), ['scheduler-retention']);
    await app?.dispose();
    MemoryAuditStore.clear();

    await boot({ trail: 'ops', runs: { exclude: [] } });
    await recorder.on(finished('succeeded', { schedule: 'audit.ship' }));
    assert.deepStrictEqual(await schedulesOf(), ['audit.ship']);
  });

  it('records only the schedules runs.schedules names or prefixes, less those runs.exclude names', async () => {
    const names = ['billing.invoices', 'close-day', 'import-rates', 'billing', 'billing.drafts'];
    await boot({ trail: 'ops', runs: { schedules: ['billing.*', 'close-day'] } });
    for (const schedule of names) await recorder.on(finished('succeeded', { schedule }));
    assert.deepStrictEqual(await schedulesOf(), ['billing.invoices', 'close-day', 'billing.drafts']);
    await app?.dispose();
    MemoryAuditStore.clear();

    await boot({ trail: 'ops', runs: { schedules: ['billing.*', 'close-day'], exclude: ['billing.drafts'] } });
    for (const schedule of names) await recorder.on(finished('succeeded', { schedule }));
    assert.deepStrictEqual(await schedulesOf(), ['billing.invoices', 'close-day']);
  });

  it('records only the end statuses runs.statuses lists, and does not filter other events by status', async () => {
    await boot({ trail: 'ops', runs: { statuses: ['failed', 'dead'], events: ['started', 'finished'] } });

    await recorder.on(finished('succeeded'));
    await recorder.on(finished('dead'));
    await recorder.on(started);

    assert.deepStrictEqual(
      (await recorded()).map((e) => [e.action, dataOf(e).status]),
      [
        ['scheduler.run.finished', 'dead'],
        ['scheduler.run.started', undefined],
      ],
    );
  });

  it('records nothing for an empty runs.events', async () => {
    await boot({ trail: 'ops', runs: { events: [] } });

    for (const event of [started, retrying, finished('succeeded'), paused]) await recorder.on(event);

    assert.deepStrictEqual(await recorded(), []);
  });

  it('on a reject trail whose store fails, resolves: a run that ended is never undone by its record', async () => {
    await boot({ trail: 'strict' });
    MemoryAuditStore.failNext(1);

    await recorder.on(finished('succeeded'));

    assert.deepStrictEqual(MemoryAuditStore.events('strict'), []);
  });

  it('rejects with the error of a write the audit service refuses, for the scheduler to log', async () => {
    await boot({ trail: 'ops' });
    const service: AuditService = audit();
    const record = service.record.bind(service);
    service.record = (input, options) => (!isList(input) && input.action === 'scheduler.run.finished' ? Promise.reject(new AuditWriteFailed('refused by the test')) : record(input, options));

    try {
      await assert.rejects(recorder.on(finished('succeeded')), AuditWriteFailed);
    } finally {
      service.record = record;
    }
  });

  it('rejects with AuditConfigError on a trail that is not configured', async () => {
    await boot({ trail: 'nowhere' });

    await assert.rejects(recorder.on(finished('succeeded')), AuditConfigError);
  });

  it('validates audit.scheduler.runs against its schema', async () => {
    await assert.rejects(appWith({ runs: { events: ['ended'] } }), /audit\.scheduler\.runs\.events\.0 must be equal to one of the allowed values/);
    await assert.rejects(appWith({ runs: { statuses: ['done'] } }), /audit\.scheduler\.runs\.statuses\.0 must be equal to one of the allowed values/);
    await assert.rejects(appWith({ runs: { include: ['close-day'] } }), /audit\.scheduler\.runs\.include property name is invalid/);
  });
});
