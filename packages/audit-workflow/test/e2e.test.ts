import 'mocha';
import { expect } from 'chai';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import { UNATTENDED, principalKey } from '@spinajs/principal';
import { Workflow, WorkflowDefinition, WorkflowService } from '@spinajs/workflow';
import type { WorkflowContext } from '@spinajs/workflow';

import { bootWorkflowWithAudit, engine, recorded, requestStore } from './support/env.js';

// Unique class names: DI shares instances by class name across the test files of one mocha process.
@Workflow('awf-saga')
export class AwfE2eSaga extends WorkflowDefinition<null, never> {
  public async run(ctx: WorkflowContext<null>): Promise<never> {
    await ctx.step('reserve', () => 'r-1', { compensate: () => Promise.resolve() });
    return ctx.step('charge', () => {
      throw new Error('declined');
    });
  }
}

@Workflow('awf-saga-stuck')
export class AwfE2eSagaStuck extends WorkflowDefinition<null, never> {
  public async run(ctx: WorkflowContext<null>): Promise<never> {
    await ctx.step('reserve', () => 'r-1', { compensate: () => Promise.reject(new Error('release refused')) });
    return ctx.step('charge', () => {
      throw new Error('declined');
    });
  }
}

@Workflow('awf-fail')
export class AwfE2eFail extends WorkflowDefinition<null, never> {
  public run(ctx: WorkflowContext<null>): Promise<never> {
    return ctx.step('charge', () => {
      throw new Error('declined');
    });
  }
}

@Workflow('awf-wait')
export class AwfE2eWait extends WorkflowDefinition<null, unknown> {
  public async run(ctx: WorkflowContext<null>): Promise<unknown> {
    return (await ctx.waitForEvent('go'))?.payload ?? null;
  }
}

const as = <T>(id: string, fn: () => Promise<T>): Promise<T> => requestStore().run({ Principal: { type: 'user', id } }, fn);
const row = (e: { action: string; outcome: string; actor: string; data: Readonly<Record<string, unknown>> }) => [e.action, e.outcome, e.actor, e.data];

describe('workflow instances and steps in the audit trail', function () {
  this.timeout(60000);

  let service: WorkflowService;

  beforeEach(async () => {
    await bootWorkflowWithAudit({ workflowAudit: { trail: 'ops' } });
    service = await DI.resolve(WorkflowService);
    MemoryAuditStore.clear();
  });
  afterEach(() => DI.dispose());

  it('records a failed step, its compensation and the compensated end as failed', async () => {
    await as('7', () => service.start('awf-saga', null));
    await (await engine()).tick();
    const unattended = principalKey(UNATTENDED);
    const events = await recorded();
    expect(events.map(row)).to.deep.equal([
      ['workflow.instance.started', 'ok', principalKey({ type: 'user', id: '7' }), { workflow: 'awf-saga', version: 1 }],
      ['workflow.step.finished', 'ok', unattended, { workflow: 'awf-saga', version: 1, step: 'reserve', kind: 'step', status: 'succeeded', attempt: 1, durationMs: 0 }],
      ['workflow.step.finished', 'failed', unattended, { workflow: 'awf-saga', version: 1, step: 'charge', kind: 'step', status: 'failed', attempt: 1, durationMs: 0, error: { name: 'Error', step: 'charge' } }],
      ['workflow.step.compensated', 'ok', unattended, { workflow: 'awf-saga', version: 1, step: 'reserve', status: 'succeeded' }],
      ['workflow.instance.finished', 'failed', unattended, { workflow: 'awf-saga', version: 1, status: 'compensated', reason: 'error' }],
    ]);
  });

  it('records a compensation that fails as failed', async () => {
    await service.start('awf-saga-stuck', null);
    await (await engine()).tick();
    const compensated = (await recorded()).filter((e) => e.action === 'workflow.step.compensated').map((e) => [e.outcome, e.data.step, e.data.status]);
    expect(compensated).to.deep.equal([['failed', 'reserve', 'failed']]);
  });

  it('records a failed instance as failed, and its retry with the caller as the actor', async () => {
    const { id } = await service.start('awf-fail', null);
    await (await engine()).tick();
    await as('10', () => service.retry(id));

    const events = (await recorded()).slice(-2);
    expect(events.map((e) => [e.action, e.outcome, e.actor])).to.deep.equal([
      ['workflow.instance.finished', 'failed', principalKey(UNATTENDED)],
      ['workflow.instance.retry-requested', 'ok', principalKey({ type: 'user', id: '10' })],
    ]);
    expect(events[0].data).to.deep.equal({ workflow: 'awf-fail', version: 1, status: 'failed', reason: 'error' });
  });

  it("records a signal and a cancel with their callers, and the cancelled end without the caller's text", async () => {
    const { id } = await service.start('awf-wait', null);
    await (await engine()).tick();
    await as('8', () => service.signal(id, 'other', null));
    await as('9', () => service.cancel(id, 'asked by ann@example.com'));
    await (await engine()).tick();

    const events = (await recorded()).slice(1);
    expect(events.map((e) => [e.action, e.outcome, e.actor])).to.deep.equal([
      ['workflow.instance.signalled', 'ok', principalKey({ type: 'user', id: '8' })],
      ['workflow.instance.cancel-requested', 'ok', principalKey({ type: 'user', id: '9' })],
      ['workflow.instance.finished', 'ok', principalKey(UNATTENDED)],
    ]);
    expect(events[0].data).to.deep.equal({ workflow: 'awf-wait', version: 1, signal: 'other' });
    expect(events[2].data).to.deep.equal({ workflow: 'awf-wait', version: 1, status: 'cancelled', reason: 'cancelled' });
  });
});
