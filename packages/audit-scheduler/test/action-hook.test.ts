import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import 'mocha';
import '@spinajs/log';
import { AuditConfigError, AuditWriteFailed, audit } from '@spinajs/audit';
import type { AuditEvent, AuditInput, AuditService } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import type { Log } from '@spinajs/log-common';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import { RunConflict } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { SchedulerAuditActionHook } from '../src/index.js';

const TRAILS = {
  ops: { store: 'MemoryAuditStore', retry: { attempts: 1 } },
  strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
};
const appWith = (scheduler: Record<string, unknown>): Promise<TestApp> => createTestApp({ bootstrap: false, config: { audit: { trails: TRAILS, scheduler } } });

const BY = { kind: 'user', id: '7', name: 'anna' } as const;
const PAUSE: SchedulerActionInfo = { action: 'pause', triggeredBy: BY, request: { schedule: 'close-day', hard: false } };
// As the service builds it: a shallow frozen copy whose params are the caller's own object.
const runWith = (params: Record<string, unknown>): SchedulerActionInfo => ({ action: 'run', triggeredBy: BY, request: Object.freeze({ schedule: 'close-day', force: false, params }) });

// Unique class name: DI shares instances by class name across the test files of one mocha process.
class AuditSchedulerLoggingHook extends SchedulerAuditActionHook {
  public readonly errors: unknown[] = [];

  protected override log(): Pick<Log, 'error'> {
    return {
      error: (fields: unknown) => {
        this.errors.push(fields);
      },
    };
  }
}

const isList = (input: AuditInput | readonly AuditInput[]): input is readonly AuditInput[] => Array.isArray(input);
const dataOf = (e: AuditEvent): Readonly<Record<string, unknown>> => e.data;
const settle = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (err: unknown) => err,
  );

async function recorded(trail: string): Promise<readonly AuditEvent[]> {
  await audit().flush();
  return MemoryAuditStore.events(trail);
}

/** Makes the audit service reject every write of one outcome, whatever the store or the trail would do. */
function refuse(outcome: string): () => void {
  const service: AuditService = audit();
  const record = service.record.bind(service);
  service.record = (input, options) => (!isList(input) && input.outcome === outcome ? Promise.reject(new AuditWriteFailed('refused by the test')) : record(input, options));
  return () => {
    service.record = record;
  };
}

describe('SchedulerAuditActionHook', function () {
  this.timeout(20000);

  let app: TestApp | undefined;
  let hook: SchedulerAuditActionHook;

  const boot = async (scheduler: Record<string, unknown>): Promise<void> => {
    app = await appWith(scheduler);
    hook = await DI.resolve(SchedulerAuditActionHook);
  };

  beforeEach(() => MemoryAuditStore.clear());

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('records an action that succeeded as ok, with the schedule as the subject', async () => {
    await boot({ trail: 'ops' });

    assert.deepStrictEqual(await hook.aroundAction(PAUSE, async () => ({})), {});

    const events = await recorded('ops');
    assert.strictEqual(events.length, 1);
    const [event] = events;
    assert.deepStrictEqual([event.kind, event.action, event.outcome], ['action', 'scheduler.action.pause', 'ok']);
    assert.deepStrictEqual(event.subject, { type: 'schedule', id: 'close-day' });
    assert.deepStrictEqual(dataOf(event).triggeredBy, BY);
    assert.deepStrictEqual(dataOf(event).request, PAUSE.request);
    assert.deepStrictEqual(dataOf(event).result, {});
    assert.strictEqual(typeof dataOf(event).ms, 'number');
  });

  it('stamps the principal of the request store as the actor, else the unattended principal', async () => {
    await boot({ trail: 'ops' });
    const als = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

    await als.run({ Principal: { type: 'user', id: '7' } }, () => hook.aroundAction(PAUSE, async () => ({})));
    await hook.aroundAction(PAUSE, async () => ({}));

    assert.deepStrictEqual(
      (await recorded('ops')).map((e) => e.actor),
      [principalKey({ type: 'user', id: '7' }), principalKey(UNATTENDED)],
    );
  });

  it('records an action that failed and rethrows its error unchanged', async () => {
    await boot({ trail: 'ops' });
    const thrown = new RunConflict('busy', 'r-1');

    assert.strictEqual(await settle(hook.aroundAction(PAUSE, () => Promise.reject(thrown))), thrown);

    const [event] = await recorded('ops');
    assert.strictEqual(event.outcome, 'failed');
    assert.strictEqual(dataOf(event).error, 'RunConflict');
    assert.ok(!('result' in dataOf(event)));
  });

  it('records a Forbidden or an AuthenticationFailed as denied', async () => {
    await boot({ trail: 'ops' });

    await assert.rejects(
      hook.aroundAction(PAUSE, () => Promise.reject(new Forbidden('no'))),
      Forbidden,
    );
    await assert.rejects(
      hook.aroundAction(PAUSE, () => Promise.reject(new AuthenticationFailed('who'))),
      AuthenticationFailed,
    );

    assert.deepStrictEqual(
      (await recorded('ops')).map((e) => [e.outcome, dataOf(e).error]),
      [
        ['denied', 'Forbidden'],
        ['denied', 'AuthenticationFailed'],
      ],
    );
  });

  it('on a reject trail, writes a confirmed attempt before the action and the outcome after it', async () => {
    await boot({ trail: 'strict' });
    let before: readonly AuditEvent[] = [];

    await hook.aroundAction(PAUSE, async () => {
      before = [...MemoryAuditStore.events('strict')];
      return {};
    });

    assert.deepStrictEqual(
      before.map((e) => e.outcome),
      ['attempt'],
    );
    assert.ok(!('result' in dataOf(before[0])));
    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => e.outcome),
      ['attempt', 'ok'],
    );
  });

  it('on a reject trail, records an action that failed after its attempt and rethrows its error unchanged', async () => {
    await boot({ trail: 'strict' });
    const thrown = new RunConflict('busy', 'r-1');

    assert.strictEqual(await settle(hook.aroundAction(PAUSE, () => Promise.reject(thrown))), thrown);

    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => [e.outcome, dataOf(e).error]),
      [
        ['attempt', undefined],
        ['failed', 'RunConflict'],
      ],
    );
  });

  it('records the request as it was asked, not as the caller changed its params later', async () => {
    await boot({ trail: 'ops' });
    const params = { day: '2026-12-01' };

    await hook.aroundAction(runWith(params), async () => ({ runId: 'r-1', forced: false }));
    params.day = '2026-12-02';

    const [event] = await recorded('ops');
    assert.deepStrictEqual(dataOf(event).request, { schedule: 'close-day', force: false, params: { day: '2026-12-01' } });
  });

  it('copies a request holding a bigint, which is recorded as its digits', async () => {
    await boot({ trail: 'ops' });
    const params: Record<string, unknown> = { day: '2026-12-01', limit: 10n };

    await hook.aroundAction(runWith(params), async () => ({ runId: 'r-1', forced: false }));
    Object.assign(params, { day: '2026-12-02', limit: 20n });

    const [event] = await recorded('ops');
    assert.deepStrictEqual((dataOf(event).request as { params?: unknown }).params, { day: '2026-12-01', limit: '10' });
  });

  it('on a reject trail, records one request in the attempt and the outcome when params change during the action', async () => {
    await boot({ trail: 'strict' });
    const params = { day: '2026-12-01' };

    await hook.aroundAction(runWith(params), async () => {
      params.day = '2026-12-02';
      return { runId: 'r-1', forced: false };
    });

    const requests = MemoryAuditStore.events('strict').map((e) => dataOf(e).request);
    assert.strictEqual(requests.length, 2);
    assert.deepStrictEqual(requests[0], requests[1]);
    assert.deepStrictEqual((requests[1] as { params?: unknown }).params, { day: '2026-12-01' });
  });

  it('passes a request it cannot copy to the audit service as it is: on a continue trail the result stays and the loss is logged', async () => {
    app = await appWith({ trail: 'ops' });
    const logging = await DI.resolve(AuditSchedulerLoggingHook);
    const details: SchedulerActionDetails = { runId: 'r-1', forced: false };

    const params: Record<string, unknown> = {};
    params.self = params;

    assert.strictEqual(await logging.aroundAction(runWith(params), async () => details), details);

    assert.strictEqual(logging.errors.length, 1);
    assert.deepStrictEqual(await recorded('ops'), []);
  });

  it('on a reject trail, refuses the action when its attempt cannot be written', async () => {
    await boot({ trail: 'strict' });
    MemoryAuditStore.failNext(1);
    let ran = false;

    await assert.rejects(
      hook.aroundAction(PAUSE, async () => {
        ran = true;
        return {};
      }),
      AuditWriteFailed,
    );

    assert.strictEqual(ran, false);
    assert.deepStrictEqual(MemoryAuditStore.events('strict'), []);
  });

  it('on a reject trail, keeps the result when the outcome cannot be stored; the audit service reports the loss', async () => {
    app = await appWith({ trail: 'strict' });
    const logging = await DI.resolve(AuditSchedulerLoggingHook);
    const details: SchedulerActionDetails = { resumed: true };

    const result = await logging.aroundAction(PAUSE, async () => {
      MemoryAuditStore.failNext(1);
      return details;
    });

    assert.strictEqual(result, details);
    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => e.outcome),
      ['attempt'],
    );
    assert.deepStrictEqual(logging.errors, []);
  });

  it('keeps the result when recording the outcome rejects, and logs the loss once on audit-scheduler', async () => {
    app = await appWith({ trail: 'strict' });
    const logging = await DI.resolve(AuditSchedulerLoggingHook);
    const details: SchedulerActionDetails = { resumed: true };

    const restore = refuse('ok');
    try {
      assert.strictEqual(await logging.aroundAction(PAUSE, async () => details), details);
    } finally {
      restore();
    }

    assert.strictEqual(logging.errors.length, 1);
    assert.deepStrictEqual(
      MemoryAuditStore.events('strict').map((e) => e.outcome),
      ['attempt'],
    );
  });

  it('on a continue trail whose store fails, resolves with the details and throws nothing on flush', async () => {
    await boot({ trail: 'ops' });
    MemoryAuditStore.failNext(1);
    const details: SchedulerActionDetails = { resumed: false };

    assert.strictEqual(await hook.aroundAction(PAUSE, async () => details), details);
    await audit().flush();
  });

  it('records only the actions audit.scheduler.actions lists', async () => {
    await boot({ trail: 'ops', actions: ['pause'] });
    let calls = 0;

    await hook.aroundAction({ ...PAUSE, action: 'run' }, async () => {
      calls++;
      return {};
    });

    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(await recorded('ops'), []);
  });

  it('records nothing for an empty audit.scheduler.actions', async () => {
    await boot({ trail: 'ops', actions: [] });

    await hook.aroundAction(PAUSE, async () => ({}));
    await hook.aroundAction({ action: 'prune', triggeredBy: BY, request: {} }, async () => ({}));

    assert.deepStrictEqual(await recorded('ops'), []);
  });

  it('takes the subject from the details when the request names no schedule, and none for prune', async () => {
    await boot({ trail: 'ops' });
    const cancel: SchedulerActionInfo = { action: 'cancel', triggeredBy: BY, request: { runId: 'r-1' } };

    await hook.aroundAction(cancel, async () => ({ schedule: 'close-day', tenant: null, status: 'queued' }));
    await assert.rejects(
      hook.aroundAction(cancel, () => Promise.reject(new RunConflict('gone', 'r-1'))),
      RunConflict,
    );
    await hook.aroundAction({ action: 'prune', triggeredBy: BY, request: {} }, async () => ({ orphanedSchedules: 0, runs: 0, logs: 0, errors: 0 }));

    assert.deepStrictEqual(
      (await recorded('ops')).map((e) => [e.action, e.outcome, e.subject]),
      [
        ['scheduler.action.cancel', 'ok', { type: 'schedule', id: 'close-day' }],
        ['scheduler.action.cancel', 'failed', undefined],
        ['scheduler.action.prune', 'ok', undefined],
      ],
    );
  });

  it('names a schedule wider than the subject column by its digest and keeps the name in data.request', async () => {
    await boot({ trail: 'ops' });
    const name = 's'.repeat(300);

    await hook.aroundAction({ ...PAUSE, request: { schedule: name, hard: false } }, async () => ({}));

    const [event] = await recorded('ops');
    assert.deepStrictEqual(event.subject, { type: 'schedule', id: createHash('sha256').update(name).digest('hex') });
    assert.strictEqual(event.subject?.id.length, 64);
    assert.strictEqual((dataOf(event).request as { schedule?: unknown }).schedule, name);
  });

  it('refuses every recorded action on a trail that is not configured, before the action runs', async () => {
    await boot({ trail: 'nowhere' });
    let ran = false;

    await assert.rejects(
      hook.aroundAction(PAUSE, async () => {
        ran = true;
        return {};
      }),
      AuditConfigError,
    );
    assert.strictEqual(ran, false);
  });

  it('validates audit.scheduler against its schema', async () => {
    await assert.rejects(appWith({ actions: ['restart'] }), /audit\.scheduler\.actions\.0 must be equal to one of the allowed values/);
    await assert.rejects(appWith({ trial: 'ops' }), /audit\.scheduler\.trial property name is invalid/);
  });

  it("records into the trail 'default' without an audit.scheduler section", async () => {
    app = await createTestApp({ bootstrap: false, config: { audit: { trails: { default: { store: 'MemoryAuditStore' } } } } });
    hook = await DI.resolve(SchedulerAuditActionHook);

    await hook.aroundAction(PAUSE, async () => ({}));

    assert.deepStrictEqual(
      (await recorded('default')).map((e) => e.action),
      ['scheduler.action.pause'],
    );
  });
});
