import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Clock, DurableSystemClock } from '@spinajs/durable';
import { Orm } from '@spinajs/orm';
import { Workflow, WorkflowDefinition, WorkflowEngine, WorkflowService, WorkflowWorker, type WorkflowContext } from '../src/index.js';
import type { WorkflowConfig } from '../src/workflow-config.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv, waitFor } from './support/env.js';
import type { FakeClock } from '@spinajs/durable/testing';
import { TestCrash } from './support/faults.js';
import { deferred, instance, pick, rejects, stepsOf, T0 } from './support/rows.js';

let started = deferred();
let gate = deferred<string>();
let deadlineAttempts: number[] = [];
let crashRuns = 0;
const request = new AsyncLocalStorage<string>();
let seen: { request?: string; transaction: boolean }[] = [];

@Workflow('wk-noop')
export class WkNoop extends WorkflowDefinition<null, string> {
  public run(): Promise<string> {
    return Promise.resolve('done');
  }
}

@Workflow('wk-abortable')
export class WkAbortable extends WorkflowDefinition<null, string> {
  public run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step('work', ({ signal }) => {
      started.resolve();
      return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
    });
  }
}

@Workflow('wk-stubborn')
export class WkStubborn extends WorkflowDefinition<null, string> {
  public run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step('work', () => {
      started.resolve();
      return gate.promise;
    });
  }
}

@Workflow('wk-deadline', { timeout: '1h' })
export class WkDeadline extends WorkflowDefinition<null, void> {
  public run(ctx: WorkflowContext<null>): Promise<void> {
    return ctx.step(
      'slow',
      ({ attempt }) => {
        deadlineAttempts.push(attempt);
        throw new Error('not yet');
      },
      { retry: { attempts: 5, backoff: 'fixed', delay: '2h' } },
    );
  }
}

@Workflow('wk-overrun', { timeout: '1h' })
export class WkOverrun extends WorkflowDefinition<null, string> {
  public run(ctx: WorkflowContext<null>): Promise<string> {
    return ctx.step('work', () => {
      started.resolve();
      return gate.promise;
    });
  }
}

@Workflow('wk-crash')
export class WkCrash extends WorkflowDefinition<null, void> {
  public run(): Promise<void> {
    crashRuns++;
    return Promise.reject(new TestCrash('run'));
  }
}

@Workflow('wk-context')
export class WkContext extends WorkflowDefinition<null, void> {
  public run(ctx: WorkflowContext<null>): Promise<void> {
    return ctx.step('look', () => {
      seen.push({ request: request.getStore(), transaction: DI.get(Orm)?.Connections.get('sqlite')?.Transactions.Ambient !== undefined });
    });
  }
}

/** SQLite clamps the concurrency to 1; these steps open no transaction, so several run side by side. */
class ParallelEngine extends WorkflowEngine {
  public beforeClaim = (): Promise<void> => Promise.resolve();

  public get running(): number {
    return this.active.size;
  }

  public async resolve(): Promise<void> {
    await super.resolve();
    const { lease } = this.store;
    const claim = lease.claim.bind(lease);
    lease.claim = async (...args) => {
      await this.beforeClaim();
      return claim(...args);
    };
  }

  protected clampConcurrency(config: WorkflowConfig): WorkflowConfig {
    return config;
  }
}

describe('WorkflowWorker, shutdown and deadlines', () => {
  let service: WorkflowService;
  let clock: FakeClock;

  async function boot(workflow: Record<string, unknown> = {}): Promise<void> {
    ({ clock } = await bootTestEnv({ workflow }));
    service = await DI.resolve(WorkflowService);
  }

  beforeEach(() => {
    started = deferred();
    gate = deferred<string>();
    deadlineAttempts = [];
    crashRuns = 0;
  });
  after(disposeTestEnv);

  it('the worker ticks the engine every workflow.tick', async () => {
    await boot({ enabled: true, tick: 1000 });
    const { id } = await service.start('wk-noop', null);
    await DI.resolve(WorkflowWorker);
    expect(clock.pendingTimers).to.equal(1);
    await clock.advance(1000);
    await waitFor(async () => (await instance(id)).Status === 'completed');
  });

  it('claims other due instances while a long step runs, up to workflow.concurrency', async () => {
    await boot({ enabled: true, tick: 1000, concurrency: 2 });
    const worker = await DI.resolve(WorkflowWorker);
    worker.Engine = await DI.resolve(ParallelEngine, [{ replicaId: 'r1' }]);
    const long = await service.start('wk-stubborn', null);
    await clock.advance(1000);
    await started.promise;
    const quick = await service.start('wk-noop', null);
    await clock.advance(1000);
    await waitFor(async () => (await instance(quick.id)).Status === 'completed');
    expect((await instance(long.id)).Status).to.equal('running');
    gate.resolve('done');
    await waitFor(async () => (await instance(long.id)).Status === 'completed');
  });

  it('hands over a crash that came while it was claiming the next instance', async () => {
    await boot({ concurrency: 2 });
    await service.start('wk-crash', null);
    clock.set(T0 + 1);
    await service.start('wk-noop', null);
    const r1 = await DI.resolve(ParallelEngine, [{ replicaId: 'r1' }]);
    let claims = 0;
    r1.beforeClaim = async () => {
      if (++claims === 2) await waitFor(() => crashRuns === 1 && r1.running === 0);
    };
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    const launched = await r1.claimDue().finally(() => process.off('unhandledRejection', note));
    expect(unhandled).to.deep.equal([]);
    expect(launched.length).to.equal(1);
    expect(await rejects(launched[0])).to.be.instanceOf(TestCrash);
  });

  it('an engine whose activation crashed claims nothing more', async () => {
    await boot();
    const dead = await service.start('wk-crash', null);
    const r1 = await engine();
    const [crashed] = await r1.claimDue();
    expect(await rejects(crashed)).to.be.instanceOf(TestCrash);
    const { id } = await service.start('wk-noop', null);
    expect(await r1.claimDue()).to.deep.equal([]);
    expect((await instance(id)).ClaimedBy).to.equal(null);
    expect((await instance(dead.id)).ClaimedBy).to.equal('r1');
  });

  it('runs instances outside the request and the transaction the worker was resolved in', async () => {
    // real timers: a fake clock's timer runs in the context of the code that advances it, not of the code that set it
    await bootTestEnv({ workflow: { enabled: true, tick: 50 }, register: () => DI.register(() => new DurableSystemClock()).as(Clock) });
    seen = [];
    const { id } = await (await DI.resolve(WorkflowService)).start('wk-context', null);
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite')!;
    await request.run('r1', () => driver.transaction(async () => void (await DI.resolve(WorkflowWorker))));
    await waitFor(async () => (await instance(id)).Status === 'completed');
    expect(seen).to.deep.equal([{ request: undefined, transaction: false }]);
  });

  it('workflow.enabled false starts no loop', async () => {
    await boot({ enabled: false });
    await DI.resolve(WorkflowWorker);
    expect(clock.pendingTimers).to.equal(0);
  });

  it('a crashed tick stops the loop: the dead replica keeps its claim and never ticks again', async () => {
    await boot({ enabled: true, tick: 1000 });
    const { id } = await service.start('wk-crash', null);
    await DI.resolve(WorkflowWorker);
    await clock.advance(1000);
    await waitFor(() => clock.pendingTimers === 0);
    expect(pick(await instance(id), 'Status', 'Error')).to.deep.equal({ Status: 'running', Error: null });
    expect((await instance(id)).ClaimedBy).to.not.equal(null);
    await clock.advance(120_000);
    expect(crashRuns).to.equal(1);
  });

  it('stop() aborts running activations as shutdown, releases their lease and ends the ticks', async () => {
    await boot();
    const { id } = await service.start('wk-abortable', null);
    const r1 = await engine();
    const tick = r1.tick();
    await started.promise;
    await r1.stop();
    await tick;
    expect(pick(await instance(id), 'Status', 'ClaimedBy')).to.deep.equal({ Status: 'running', ClaimedBy: null });
    expect((await stepsOf(id)).length).to.equal(0);
    await r1.tick();
    expect((await instance(id)).Status).to.equal('running');
  });

  it('stop() waits at most workflow.shutdownGrace for an activation that ignores the abort', async () => {
    await boot();
    await service.start('wk-stubborn', null);
    const r1 = await engine();
    const tick = r1.tick();
    await started.promise;
    let stopped = false;
    const stopping = r1.stop().then(() => (stopped = true));
    await clock.advance(2_000);
    await stopping;
    expect(stopped).to.equal(true);
    gate.resolve('late');
    await clock.advance(2_000);
    await tick;
  });

  it('an activation that outlives the container still ends its heartbeat', async () => {
    await boot();
    await service.start('wk-stubborn', null);
    const tick = (await engine()).tick();
    await started.promise;
    const disposed = DI.dispose();
    await clock.advance(2_000);
    await disposed;
    await clock.advance(2_000);
    await tick;
    expect(clock.pendingTimers).to.equal(0);
  });

  it('stop() is shared by every caller: a worker dispose and an engine dispose wait the grace once', async () => {
    await boot();
    const r1 = await engine();
    expect(r1.stop()).to.equal(r1.stop());
    await r1.dispose();
  });

  it('a step still running at the deadline is aborted and the instance fails with Reason timeout, not completed', async () => {
    // a lease longer than the deadline: no heartbeat renewal comes due while the fake clock jumps
    await boot({ leaseTtl: 4 * 3_600_000 });
    const { id } = await service.start('wk-overrun', null);
    const r1 = await engine();
    const tick = r1.tick();
    await started.promise;
    await clock.advance(3_600_000);
    gate.resolve('late');
    await clock.advance(2_000);
    await clock.advance(2_000);
    await tick;
    const row = await instance(id);
    expect(pick(row, 'Status', 'Reason', 'ClaimedBy')).to.deep.equal({ Status: 'failed', Reason: 'timeout', ClaimedBy: null });
    expect(row.Error?.name).to.equal('WorkflowTimeout');
    expect(clock.pendingTimers).to.equal(0);
  });

  it('an instance past its timeout fails with Reason timeout; parks never sleep past the deadline', async () => {
    await boot();
    const { id } = await service.start('wk-deadline', null);
    const r1 = await engine();
    await r1.tick();
    expect(pick(await instance(id), 'Status', 'WakeAt')).to.deep.equal({ Status: 'running', WakeAt: T0 + 3_600_000 });
    clock.set(T0 + 3_600_000);
    await r1.tick();
    const row = await instance(id);
    expect(pick(row, 'Status', 'Reason')).to.deep.equal({ Status: 'failed', Reason: 'timeout' });
    expect(pick(row.Error!, 'name', 'message')).to.deep.equal({ name: 'WorkflowTimeout', message: "workflow 'wk-deadline' passed its timeout of 3600000 ms" });
    expect(deadlineAttempts).to.deep.equal([1]);
  });
});
