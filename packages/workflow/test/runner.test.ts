import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Workflow, WorkflowDefinition, type WorkflowContext } from '../src/index.js';
import { WorkflowConnection } from '../src/connection.js';
import { ActivationRunner } from '../src/runner.js';
import { InstanceStore } from '../src/store.js';
import { WORKFLOW_DEFAULTS } from './support/activation.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { TestCrash } from './support/faults.js';
import { deferred, instance, pick, rejects, seedInstance, stepsOf, T0 } from './support/rows.js';

let started = deferred();

@Workflow('run-add')
export class RunAdd extends WorkflowDefinition<number, number> {
  public run(ctx: WorkflowContext<number>): Promise<number> {
    return ctx.step('add', () => ctx.input + 1);
  }
}

@Workflow('run-dead')
export class RunDead extends WorkflowDefinition {
  public run(): Promise<never> {
    return Promise.reject(new TestCrash('run'));
  }
}

@Workflow('run-abortable')
export class RunAbortable extends WorkflowDefinition<null, void> {
  public run(ctx: WorkflowContext<null>): Promise<void> {
    return ctx.step('work', ({ signal }) => {
      started.resolve();
      return new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
    });
  }
}

describe('ActivationRunner', () => {
  let store: InstanceStore;
  let runner: ActivationRunner;
  let crashes: number;

  beforeEach(async () => {
    await bootTestEnv();
    started = deferred();
    crashes = 0;
    await DI.resolve(WorkflowConnection);
    store = DI.resolve(InstanceStore, ['r1']);
    runner = await DI.resolve(ActivationRunner, [store, WORKFLOW_DEFAULTS, false, () => crashes++]);
  });
  afterEach(disposeTestEnv);

  /** Without an engine: the claim is made here. */
  async function start(id: string, workflow: string, input: unknown = null) {
    await seedInstance(id, { Workflow: workflow, Input: input });
    const claim = await store.lease.claim(store.target(id), 'r1', 60_000, T0);
    return runner.start(id, claim!.epoch, T0);
  }
  const row = async (id: string) => pick(await instance(id), 'Status', 'Result', 'ClaimedBy', 'Attempt');

  it('runs a claimed instance to its end and releases it', async () => {
    await (await start('a', 'run-add', 4)).done;
    expect(await row('a')).to.deep.equal({ Status: 'completed', Result: 5, ClaimedBy: null, Attempt: 1 });
    expect((await stepsOf('a')).map((s) => s.Key)).to.deep.equal(['step:add#1']);
  });

  it('an abort for a shutdown releases the instance and leaves its status', async () => {
    const activation = await start('b', 'run-abortable');
    await started.promise;
    activation.abort('shutdown');
    await activation.done;
    expect(await row('b')).to.deep.equal({ Status: 'running', Result: null, ClaimedBy: null, Attempt: 0 });
  });

  it('a crash rejects, is reported once and keeps the lease', async () => {
    const { done } = await start('c', 'run-dead');
    expect(await rejects(done)).to.be.instanceOf(TestCrash);
    expect(crashes).to.equal(1);
    expect(await row('c')).to.deep.equal({ Status: 'running', Result: null, ClaimedBy: 'r1', Attempt: 0 });
  });
});
