import 'mocha';
import { expect } from 'chai';
import { SpanKind } from '@opentelemetry/api';
import { AuditStore } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import { withSpan } from '@spinajs/tracing';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';
import { Workflow, WorkflowDefinition, WorkflowInstanceModel, WorkflowService } from '@spinajs/workflow';
import type { WorkflowContext } from '@spinajs/workflow';

import { WorkflowAuditRecorder, traceIdOf, workflowAuditEvent } from '../src/index.js';
import { TRAILS, bootWorkflowWithAudit, engine, recorded, requestStore } from './support/env.js';

// Unique class names: DI shares instances by class name across the test files of one mocha process.
@Workflow('awf-two')
export class AwfRecorderTwo extends WorkflowDefinition<null, number> {
  public async run(ctx: WorkflowContext<null>): Promise<number> {
    const one = await ctx.step('one', () => 1);
    const two = await ctx.step('two', () => 2);
    return one + two;
  }
}

@Workflow('internal.cleanup')
export class AwfRecorderCleanup extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step('sweep', () => 'swept');
  }
}

@Workflow('awf-timeline')
export class AwfRecorderTimeline extends WorkflowDefinition<null, number> {
  public async run(ctx: WorkflowContext<null>): Promise<number> {
    ctx.now();
    ctx.random();
    await ctx.sleep(1000, 'nap');
    return ctx.step('one', () => 1);
  }
}

const caller = { type: 'user', id: '42' };
const worker = { type: 'user', id: '99' };

describe('WorkflowAuditRecorder', function () {
  this.timeout(60000);

  let service: WorkflowService;
  let spans: InMemorySpans;

  const boot = async (workflowAudit: Record<string, unknown> | undefined, trails?: Record<string, unknown>): Promise<void> => {
    await bootWorkflowWithAudit({ workflowAudit, ...(trails ? { trails } : {}) });
    service = await DI.resolve(WorkflowService);
    MemoryAuditStore.clear();
  };
  /** Started by the caller inside a request span, ticked from another principal's store, as a worker loop may be. */
  const runToEnd = async (workflow: string): Promise<string> => {
    const { id } = await requestStore().run({ Principal: caller }, () => withSpan('POST /orders', { kind: SpanKind.SERVER }, () => service.start(workflow, null)));
    await requestStore().run({ Principal: worker }, async () => (await engine()).tick());
    return id;
  };

  beforeEach(() => {
    spans = useInMemorySpans();
  });
  afterEach(async () => {
    await spans.detach();
    await DI.dispose();
  });
  after(resetTracing);

  it('records a two-step workflow: started by the caller, its steps and its end unattended, under the instance trace', async () => {
    await boot({ trail: 'ops' });
    const id = await runToEnd('awf-two');

    const events = await recorded();
    expect(events.map((e) => [e.action, e.outcome, e.actor])).to.deep.equal([
      ['workflow.instance.started', 'ok', principalKey(caller)],
      ['workflow.step.finished', 'ok', principalKey(UNATTENDED)],
      ['workflow.step.finished', 'ok', principalKey(UNATTENDED)],
      ['workflow.instance.finished', 'ok', principalKey(UNATTENDED)],
    ]);
    const traceId = (await WorkflowInstanceModel.where('Id', id).first()).TraceParent?.split('-')[1];
    expect(traceId).to.match(/^[0-9a-f]{32}$/);
    expect(events.slice(1).map((e) => e.traceId)).to.deep.equal([traceId, traceId, traceId]);
    expect(events.map((e) => e.subject)).to.deep.equal(Array(4).fill({ type: 'workflow', id }));
    expect(events[1].data).to.deep.equal({ workflow: 'awf-two', version: 1, step: 'one', kind: 'step', status: 'succeeded', attempt: 1, durationMs: 0 });
    expect(events[3].data).to.deep.equal({ workflow: 'awf-two', version: 1, status: 'completed' });
  });

  it("records the step.finished of steps and emits only, unless 'kinds' lists more", async () => {
    const steps = async (workflowAudit: Record<string, unknown>): Promise<unknown[]> => {
      const { clock } = await bootWorkflowWithAudit({ workflowAudit });
      service = await DI.resolve(WorkflowService);
      MemoryAuditStore.clear();
      await service.start('awf-timeline', null);
      const eng = await engine();
      await eng.tick();
      clock.set(clock.now() + 1000);
      await eng.tick();
      return (await recorded()).filter((e) => e.action === 'workflow.step.finished').map((e) => [e.data.step, e.data.kind]);
    };

    expect(await steps({ trail: 'ops' })).to.deep.equal([['one', 'step']]);
    expect(await steps({ trail: 'ops', kinds: ['step', 'marker', 'sleep'] })).to.deep.equal([
      ['now', 'marker'],
      ['random', 'marker'],
      ['nap', 'sleep'],
      ['one', 'step'],
    ]);
  });

  it("records only the events listed in 'events'", async () => {
    await boot({ trail: 'ops', events: ['instance.finished'] });
    await runToEnd('awf-two');

    expect((await recorded()).map((e) => e.action)).to.deep.equal(['workflow.instance.finished']);
  });

  it("records nothing for a workflow 'exclude' names, and only the workflows 'workflows' names", async () => {
    await boot({ trail: 'ops', exclude: ['internal.*'] });
    await runToEnd('internal.cleanup');
    expect(await recorded()).to.deep.equal([]);

    await boot({ trail: 'ops', workflows: ['awf-*'] });
    await runToEnd('internal.cleanup');
    await runToEnd('awf-two');
    expect(new Set((await recorded()).map((e) => e.data.workflow))).to.deep.equal(new Set(['awf-two']));
  });

  it('records nothing without an audit.workflow section', async () => {
    // the default trail in memory too: a recorder that fell back to it would be seen
    await boot(undefined, { ...TRAILS, default: { store: 'MemoryAuditStore', retry: { attempts: 1 } } });
    await runToEnd('awf-two');

    await recorded();
    expect(MemoryAuditStore.events()).to.deep.equal([]);
  });

  it('refuses a section that names no trail, and a misspelt key, at boot', async () => {
    const failure = (workflowAudit: Record<string, unknown>): Promise<unknown> =>
      bootWorkflowWithAudit({ workflowAudit }).then(
        () => null,
        (err: unknown) => err,
      );
    expect(await failure({})).to.be.instanceOf(InvalidConfiguration);
    expect(String(await failure({ trail: 'ops', exlude: ['x'] }))).to.contain('audit.workflow');
  });

  it('a reject trail that cannot be written never fails the workflow', async () => {
    AwfBrokenStore.attempts = 0;
    await boot({ trail: 'strict' }, { strict: { store: 'AwfBrokenStore', onFailure: 'reject', retry: { attempts: 1 } } });
    const id = await runToEnd('awf-two');

    expect((await WorkflowInstanceModel.where('Id', id).first()).Status).to.equal('completed');
    expect(AwfBrokenStore.attempts).to.be.greaterThan(0);
    // the recorder itself resolves: the workflow does not depend on the listener port catching it
    const recorder = await DI.resolve(WorkflowAuditRecorder);
    await recorder.on({ type: 'instance.finished', instance: { id, workflow: 'awf-two', version: 1, tenant: null, traceParent: null }, status: 'completed', reason: null });
  });
});

class AwfBrokenStore extends MemoryAuditStore {
  public static attempts = 0;

  public override append(): Promise<void> {
    AwfBrokenStore.attempts++;
    return Promise.reject(new Error('store down'));
  }
}
DI.register(AwfBrokenStore).as(AuditStore);

describe('traceIdOf', () => {
  it('reads the trace id of a traceparent, and none of an all-zero or malformed one', () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    expect(traceIdOf(`00-${traceId}-b7ad6b7169203331-01`)).to.equal(traceId);
    expect(traceIdOf(`00-${'0'.repeat(32)}-${'1'.repeat(16)}-01`)).to.equal(undefined);
    expect(traceIdOf('not-a-traceparent')).to.equal(undefined);
    expect(traceIdOf(null)).to.equal(undefined);
  });
});

describe('workflowAuditEvent', () => {
  it("records a failed step's error name and step, never its message, stack or details", () => {
    const instance = { id: 'i-1', workflow: 'awf-two', version: 1, tenant: null, traceParent: null };
    const error = { name: 'Error', message: 'mailbox ann@example.com is full', stack: 'Error: mailbox ann@example.com is full', step: 'charge', details: { email: 'ann@example.com' } };
    const finished = (failure: typeof error | { name: string; message: string }) => workflowAuditEvent({ type: 'step.finished', instance, step: 'charge', kind: 'step', status: 'failed', attempt: 1, durationMs: 0, error: failure }).data?.error;
    expect(finished(error)).to.deep.equal({ name: 'Error', step: 'charge' });
    expect(finished({ name: 'TypeError', message: 'ann@example.com' })).to.deep.equal({ name: 'TypeError' });
  });

  it("records an engine's reason for the end of an instance, and a caller's cancel text as cancelled", () => {
    const instance = { id: 'i-1', workflow: 'awf-two', version: 1, tenant: null, traceParent: null };
    const reasonOf = (status: 'failed' | 'cancelled' | 'compensated', reason: string | null) => workflowAuditEvent({ type: 'instance.finished', instance, status, reason }).data?.reason;
    expect(reasonOf('cancelled', 'asked by ann@example.com')).to.equal('cancelled');
    expect(reasonOf('cancelled', 'cancelled')).to.equal('cancelled');
    for (const reason of ['fail', 'timeout', 'non-determinism', 'error', 'compensation-failed']) expect(reasonOf('failed', reason)).to.equal(reason);
    expect(reasonOf('compensated', 'error')).to.equal('error');
    expect(reasonOf('failed', null)).to.equal(undefined);
  });
});
