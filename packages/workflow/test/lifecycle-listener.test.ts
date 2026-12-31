import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { FaultInjector } from '@spinajs/durable';
import { Log } from '@spinajs/log';
import type { FakeClock } from '@spinajs/durable/testing';
import { Workflow, WorkflowDefinition, WorkflowLifecycleListener, WorkflowService, type WorkflowContext, type WorkflowLifecycleEvent } from '../src/index.js';
import { instanceSnapshot } from '../src/lifecycle.js';
import { WorkflowConnection } from '../src/connection.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { TestCrash, TestFaults } from './support/faults.js';
import { recordLog } from './support/log.js';
import { instance, pick, rejects, stepsOf, T0 } from './support/rows.js';

type Mode = 'off' | 'record' | 'throw';
let mode: Mode = 'off';
const told: { event: WorkflowLifecycleEvent; marker: unknown }[] = [];

const requestStore = () => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

class RecordingListener extends WorkflowLifecycleListener {
  public on(event: WorkflowLifecycleEvent): Promise<void> {
    if (mode === 'off') return Promise.resolve();
    if (mode === 'throw') return Promise.reject(new Error('listener down'));
    told.push({ event, marker: requestStore().getStore()?.marker });
    return Promise.resolve();
  }
}

// DI keeps registrations across boots; the listener records nothing outside this file (mode 'off').
DI.register(RecordingListener).as(WorkflowLifecycleListener);

let failCommit = false;

@Workflow('lc-two')
export class LcTwo extends WorkflowDefinition<null, number> {
  public async run(ctx: WorkflowContext<null>): Promise<number> {
    const one = await ctx.step('one', () => 1);
    const two = await ctx.step('two', () => 2);
    return one + two;
  }
}

@Workflow('lc-fail')
export class LcFail extends WorkflowDefinition<null, never> {
  public run(ctx: WorkflowContext<null>): Promise<never> {
    return ctx.step(
      'bad',
      () => {
        throw new Error('always');
      },
      { retry: { attempts: 2, backoff: 'fixed', delay: '1s' } },
    );
  }
}

@Workflow('lc-tx')
export class LcTx extends WorkflowDefinition<null, string> {
  public run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step(
      'book',
      () => {
        failCommit = true;
        return 'booked';
      },
      { transactional: true },
    );
  }
}

@Workflow('lc-nap')
export class LcNap extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    await ctx.step('one', () => 1);
    await ctx.sleep('1h', 'nap');
    return 'rested';
  }
}

@Workflow('lc-saga')
export class LcSaga extends WorkflowDefinition<null, never> {
  public async run(ctx: WorkflowContext<null>): Promise<never> {
    await ctx.step('reserve', () => 'r1', { compensate: () => Promise.resolve() });
    return ctx.step(
      'charge',
      () => {
        throw new Error('declined');
      },
      { retry: { attempts: 1 } },
    );
  }
}

@Workflow('lc-wait')
export class LcWait extends WorkflowDefinition<null, unknown> {
  public async run(ctx: WorkflowContext<null>): Promise<unknown> {
    return (await ctx.waitForEvent('go'))?.payload ?? null;
  }
}

@Workflow('lc-tx-ok')
export class LcTxOk extends WorkflowDefinition<null, string> {
  public run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step('book', () => 'booked', { transactional: true });
  }
}

const types = () => told.map((t) => t.event.type);
const stepEvents = () => told.map((t) => t.event).filter((e) => e.type === 'step.finished');

describe('WorkflowLifecycleListener', () => {
  let service: WorkflowService;
  let clock: FakeClock;

  beforeEach(async () => {
    TestFaults.reset();
    told.length = 0;
    mode = 'record';
    failCommit = false;
    ({ clock } = await bootTestEnv({ register: () => DI.register(TestFaults).as(FaultInjector) }));
    service = await DI.resolve(WorkflowService);
  });
  afterEach(() => {
    mode = 'off';
    sinon.restore();
  });
  after(disposeTestEnv);

  it('tells instance.started, step.finished for each step and instance.finished, in this order', async () => {
    const { id } = await requestStore().run({ marker: 'caller' }, () => service.start('lc-two', null));
    await (await engine()).tick();
    expect(types()).to.deep.equal(['instance.started', 'step.finished', 'step.finished', 'instance.finished']);
    const [started, one, two, finished] = told.map((t) => t.event);
    expect(started).to.deep.equal({ type: 'instance.started', instance: { id, workflow: 'lc-two', version: 1, tenant: null, traceParent: null } });
    expect(one).to.deep.include({ type: 'step.finished', step: 'one', kind: 'step', status: 'succeeded', attempt: 1, durationMs: 0, error: null });
    expect(two).to.deep.include({ step: 'two', status: 'succeeded' });
    expect(finished).to.deep.equal({ type: 'instance.finished', instance: started.instance, status: 'completed', reason: null });
    // the start in the caller's store, the activation outside it
    expect(told.map((t) => t.marker)).to.deep.equal(['caller', undefined, undefined, undefined]);
    expect(Object.isFrozen(one)).to.equal(true);
  });

  it('does not tell a step replayed from the journal again', async () => {
    TestFaults.crashOnce('workflow.after-step-fn', 'step:two');
    const { id } = await service.start('lc-two', null);
    expect(await rejects((await engine('r1')).tick())).to.be.instanceOf(TestCrash);
    clock.set(T0 + 60_001);
    await (await engine('r2')).tick();
    expect((await instance(id)).Status).to.equal('completed');
    expect(stepEvents().map((e) => (e.type === 'step.finished' ? e.step : ''))).to.deep.equal(['one', 'two']);
  });

  it('tells a failing step once, for its final failure, not per retry', async () => {
    const { id } = await service.start('lc-fail', null);
    const r1 = await engine();
    await r1.tick();
    expect(stepEvents()).to.deep.equal([]);
    clock.set(T0 + 1000);
    await r1.tick();
    expect((await instance(id)).Status).to.equal('failed');
    expect(stepEvents()).to.have.length(1);
    expect(stepEvents()[0]).to.deep.include({ step: 'bad', status: 'failed', attempt: 2 });
    expect(pick(told[told.length - 1].event as Extract<WorkflowLifecycleEvent, { type: 'instance.finished' }>, 'type', 'status', 'reason')).to.deep.equal({ type: 'instance.finished', status: 'failed', reason: 'error' });
  });

  it('does not tell a transactional step whose COMMIT fails', async () => {
    const driver = (await DI.resolve(WorkflowConnection)).root;
    const transaction = driver.transaction.bind(driver);
    sinon.stub(driver, 'transaction').callsFake(((fn: (...args: unknown[]) => Promise<unknown>, ...rest: unknown[]) => {
      const outermost = driver.Transactions.Current === undefined;
      return transaction(async (...args: unknown[]) => {
        const value = await fn(...args);
        if (outermost && failCommit) {
          failCommit = false;
          throw new Error('COMMIT failed');
        }
        return value;
      }, ...(rest as []));
    }) as typeof driver.transaction);
    const { id } = await service.start('lc-tx', null);
    await (await engine()).tick();
    expect(pick(await instance(id), 'Status', 'ClaimedBy')).to.deep.equal({ Status: 'running', ClaimedBy: null });
    expect((await stepsOf(id)).length).to.equal(0);
    expect(types()).to.deep.equal(['instance.started']);
  });

  it('tells a committed transactional step once, outside its transaction', async () => {
    const driver = (await DI.resolve(WorkflowConnection)).root;
    const inTransaction: boolean[] = [];
    const on = RecordingListener.prototype.on.bind(RecordingListener.prototype);
    sinon.stub(RecordingListener.prototype, 'on').callsFake((event: WorkflowLifecycleEvent) => {
      inTransaction.push(driver.Transactions.Current !== undefined);
      return on(event);
    });
    const { id } = await service.start('lc-tx-ok', null);
    await (await engine()).tick();
    expect((await instance(id)).Status).to.equal('completed');
    expect(stepEvents()).to.have.length(1);
    expect(stepEvents()[0]).to.deep.include({ step: 'book', kind: 'step', status: 'succeeded', attempt: 1 });
    expect(inTransaction).to.not.include(true);
  });

  it('tells no instance.finished while the instance is parked', async () => {
    const { id } = await service.start('lc-nap', null);
    const r1 = await engine();
    await r1.tick();
    expect((await instance(id)).Status).to.equal('sleeping');
    expect(types()).to.not.include('instance.finished');
    clock.set(T0 + 3_600_000);
    await r1.tick();
    expect(types().filter((t) => t === 'instance.finished')).to.have.length(1);
  });

  it('tells step.compensated for each compensation, then instance.finished compensated', async () => {
    await service.start('lc-saga', null);
    await (await engine()).tick();
    expect(types()).to.deep.equal(['instance.started', 'step.finished', 'step.finished', 'step.compensated', 'instance.finished']);
    expect(told[3].event).to.deep.include({ step: 'reserve', status: 'succeeded' });
    expect(told[4].event).to.deep.include({ status: 'compensated', reason: 'error' });
  });

  it("start() inside the caller's transaction tells after its commit, and nothing after its rollback", async () => {
    const driver = (await DI.resolve(WorkflowConnection)).root;
    await rejects(
      driver.transaction(async () => {
        await service.start('lc-two', null, { id: 'rolled-back' });
        throw new Error('rollback');
      }),
    );
    expect(types()).to.deep.equal([]);
    await driver.transaction(async () => {
      await service.start('lc-two', null, { id: 'committed' });
      expect(types()).to.deep.equal([]);
    });
    expect(told.map((t) => t.event.instance.id)).to.deep.equal(['committed']);
  });

  it('start() of an existing id tells nothing', async () => {
    await service.start('lc-two', null, { id: 'same' });
    const again = await service.start('lc-two', null, { id: 'same' });
    expect(again.created).to.equal(false);
    expect(types()).to.deep.equal(['instance.started']);
  });

  it('retry() tells instance.retry-requested', async () => {
    const { id } = await service.start('lc-fail', null);
    const r1 = await engine();
    await r1.tick();
    clock.set(T0 + 1000);
    await r1.tick();
    told.length = 0;
    await requestStore().run({ marker: 'operator' }, () => service.retry(id));
    expect(told.map((t) => [t.event.type, t.event.instance.id, t.marker])).to.deep.equal([['instance.retry-requested', id, 'operator']]);
  });

  it("retry() and signal() inside a caller's transaction tell nothing after its rollback", async () => {
    const driver = (await DI.resolve(WorkflowConnection)).root;
    const { id } = await service.start('lc-fail', null);
    const r1 = await engine();
    await r1.tick();
    clock.set(T0 + 1000);
    await r1.tick();
    told.length = 0;
    await rejects(
      driver.transaction(async () => {
        await service.retry(id);
        throw new Error('rollback');
      }),
    );
    expect(types()).to.deep.equal([]);
    const w = await service.start('lc-wait', null);
    await (await engine()).tick();
    told.length = 0;
    await rejects(
      driver.transaction(async () => {
        await service.signal(w.id, 'go', null);
        throw new Error('rollback');
      }),
    );
    expect(types()).to.deep.equal([]);
  });

  it('a listener that throws does not fail the workflow and is logged', async () => {
    mode = 'throw';
    await Log.clearLoggers();
    const log = recordLog();
    const eng = await engine();
    const { id } = await service.start('lc-two', null);
    await eng.tick();
    expect((await instance(id)).Status).to.equal('completed');
    const failed = log.lines.filter((l) => l.listener !== undefined).map((l) => pick(l, 'message', 'instanceId'));
    expect(failed).to.deep.include({ message: `workflow: RecordingListener failed on a step.finished event of instance ${id}`, instanceId: id });
    expect(failed).to.deep.include({ message: `workflow: RecordingListener failed on a instance.finished event of instance ${id}`, instanceId: id });
  });

  it("signal() and cancel() tell inside the caller's store; a cancel that changes nothing tells nothing", async () => {
    const { id } = await service.start('lc-wait', null);
    await (await engine()).tick();
    expect((await instance(id)).Status).to.equal('waiting');
    told.length = 0;
    await requestStore().run({ marker: 'signaller' }, () => service.signal(id, 'go', { ok: true }));
    await requestStore().run({ marker: 'canceller' }, () => service.cancel(id, 'stop'));
    expect(told.map((t) => [t.event.type, t.marker])).to.deep.equal([
      ['instance.signalled', 'signaller'],
      ['instance.cancel-requested', 'canceller'],
    ]);
    expect(told[0].event).to.deep.include({ signal: 'go' });
    await (await engine()).tick();
    told.length = 0;
    await service.cancel(id);
    expect(types()).to.deep.equal([]);
    expect((await service.signal(id, 'go', null)).accepted).to.equal(false);
    expect(types()).to.deep.equal([]);
  });

  it('a snapshot carries the instance tenant and trace parent', () => {
    const traceParent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    expect(instanceSnapshot({ Id: 'i', Workflow: 'w', Version: 2, Tenant: 'acme', TraceParent: traceParent })).to.deep.equal({ id: 'i', workflow: 'w', version: 2, tenant: 'acme', traceParent });
  });
});
