import 'mocha';
import { expect } from 'chai';
import { InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { FaultInjector } from '@spinajs/durable';
import type { FakeClock } from '@spinajs/durable/testing';
import { ormConnection } from '@spinajs/orm';
import { Event, OUTBOX_TABLE, OutboxRelay, QueueEvent, QueueService } from '@spinajs/queue';
// a value import: the module registers the client the configuration names
import { MemoryQueueClient } from '@spinajs/queue/testing';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';
import { v5 as uuidv5 } from 'uuid';
import { Workflow, WorkflowDefinition, WorkflowEngine, WorkflowInstanceModel, WorkflowOutboxNotConfigured, WorkflowService, type WorkflowContext } from '../src/index.js';
import { WORKFLOW_NAMESPACE } from '../src/context.js';
import { WorkflowConnection } from '../src/connection.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { TestFaults } from './support/faults.js';
import { instance, pick, rejects, stepsOf, T0 } from './support/rows.js';

@Event()
class WfOrderPlaced extends QueueEvent {
  public OrderId: string;
}

@Workflow('em-order')
export class EmOrder extends WorkflowDefinition<{ order: string }, string> {
  public async run(ctx: WorkflowContext<{ order: string }>): Promise<string> {
    await ctx.emit('placed', new WfOrderPlaced({ OrderId: ctx.input.order }));
    return 'sent';
  }
}

@Workflow('em-fan-out')
export class EmFanOut extends WorkflowDefinition<{ orders: string[] }, string> {
  public async run(ctx: WorkflowContext<{ orders: string[] }>): Promise<string> {
    await ctx.all(ctx.input.orders, (order) => ctx.emit('placed', new WfOrderPlaced({ OrderId: order })));
    await Promise.all([ctx.branch('left', () => ctx.emit('placed', new WfOrderPlaced({ OrderId: 'L' }))), ctx.branch('right', () => ctx.emit('placed', new WfOrderPlaced({ OrderId: 'R' })))]);
    return 'sent';
  }
}

@Workflow('em-shared')
export class EmShared extends WorkflowDefinition<{ orders: string[] }, string> {
  public async run(ctx: WorkflowContext<{ orders: string[] }>): Promise<string> {
    const message = new WfOrderPlaced({ OrderId: 'same' });
    await ctx.all(ctx.input.orders, () => ctx.emit('placed', message));
    return 'sent';
  }
}

const queueConfig =(outboxEnabled: boolean, outboxConnections: string[]) => ({
  queue: {
    default: 'wf-memory',
    connections: [{ name: 'wf-memory', service: 'MemoryQueueClient', defaultQueueChannel: '/queue/wf', defaultTopicChannel: '/topic/wf', options: { broker: 'wf-emit' } }],
    routing: { WfOrderPlaced: { connection: 'wf-memory' } },
    // relay: false keeps the queue service from starting a relay of its own, so only the relay below publishes
    outbox: { enabled: outboxEnabled, relay: false, connections: outboxConnections, mode: 'when-in-transaction' },
  },
});

const relay = (): Promise<OutboxRelay> => DI.resolve(OutboxRelay, [{ replicaId: 'wf-emit', autoStart: false }]);

async function outboxIds(): Promise<string[]> {
  const rows = await (await DI.resolve(WorkflowConnection)).root.select<{ MessageId: string }[]>().from(OUTBOX_TABLE).orderBy('Id');
  return rows.map((r) => r.MessageId);
}

async function published(): Promise<string[]> {
  const client = (await DI.resolve(QueueService)).get('wf-memory');
  if (!(client instanceof MemoryQueueClient)) throw new Error('the wf-memory connection is not a MemoryQueueClient');
  return client.published.map((m) => m.MessageId ?? '');
}

describe('ctx.emit through the outbox (W7)', () => {
  let service: WorkflowService;
  let clock: FakeClock;

  /** `sqlite` is the connection the `workflow` alias names in the test environment; `queue` is its second connection. */
  async function boot(outboxEnabled = true, workflow: Record<string, unknown> = {}, outboxConnections = ['sqlite']): Promise<void> {
    TestFaults.reset();
    ({ clock } = await bootTestEnv({ workflow, extra: queueConfig(outboxEnabled, outboxConnections), register: () => DI.register(TestFaults).as(FaultInjector) }));
    service = await DI.resolve(WorkflowService);
  }

  after(disposeTestEnv);

  it('writes one outbox row with the derived MessageId in the step transaction; the relay publishes it once', async () => {
    await boot();
    const { id } = await service.start('em-order', { order: 'A-1' }, { id: 'em-1' });
    await (await engine()).tick();
    const messageId = uuidv5('em-1:emit:placed#1', WORKFLOW_NAMESPACE);
    expect(pick(await instance(id), 'Status', 'Result')).to.deep.equal({ Status: 'completed', Result: 'sent' });
    expect(await outboxIds()).to.deep.equal([messageId]);
    expect(pick((await stepsOf(id))[0], 'Key', 'Kind', 'Status', 'ResultStored')).to.deep.equal({ Key: 'emit:placed#1', Kind: 'emit', Status: 'succeeded', ResultStored: false });
    await (await relay()).tick();
    expect(await published()).to.deep.equal([messageId]);
  });

  it('a crash at outbox.after-insert leaves neither an outbox row nor a journal row; the next owner emits once', async () => {
    await boot();
    TestFaults.crashOnce('outbox.after-insert');
    const { id } = await service.start('em-order', { order: 'A-2' }, { id: 'em-2' });
    await rejects((await engine('r1')).tick());
    expect(pick(await instance(id), 'Status', 'ClaimedBy')).to.deep.equal({ Status: 'running', ClaimedBy: 'r1' });
    expect(await outboxIds()).to.deep.equal([]);
    expect(await stepsOf(id)).to.have.length(0);
    clock.set(T0 + 60_001);
    await (await engine('r2')).tick();
    expect((await instance(id)).Status).to.equal('completed');
    await (await relay()).tick();
    expect(await published()).to.deep.equal([uuidv5('em-2:emit:placed#1', WORKFLOW_NAMESPACE)]);
  });

  it('a crash after the commit publishes once from the relay, and the replay writes no second row', async () => {
    await boot();
    TestFaults.crashOnce('workflow.after-journal', 'emit:placed');
    const { id } = await service.start('em-order', { order: 'A-3' }, { id: 'em-3' });
    await rejects((await engine('r1')).tick());
    expect((await instance(id)).Status).to.equal('running');
    expect((await outboxIds()).length).to.equal(1);
    await (await relay()).tick();
    clock.set(T0 + 60_001);
    await (await engine('r2')).tick();
    expect((await instance(id)).Status).to.equal('completed');
    expect((await outboxIds()).length).to.equal(1);
    // A repeated emit would not add a row (insert-or-ignore, and duplicate() accepts the same message): only the
    // writer's fault point shows that the replay asked the queue again.
    expect(TestFaults.hits.filter((h) => h === 'outbox.after-insert')).to.have.length(1);
    await (await relay()).tick();
    expect(await published()).to.deep.equal([uuidv5('em-3:emit:placed#1', WORKFLOW_NAMESPACE)]);
  });

  it('without the outbox on the workflow connection ctx.emit fails the instance, not the boot', async () => {
    await boot(false);
    const { id } = await service.start('em-order', { order: 'A-4' });
    await (await engine()).tick();
    const row = await instance(id);
    expect(pick(row, 'Status', 'Reason')).to.deep.equal({ Status: 'failed', Reason: 'error' });
    expect(pick(row.Error!, 'name', 'step')).to.deep.equal({ name: 'WorkflowOutboxNotConfigured', step: 'placed' });
  });

  it('with the outbox on another connection ctx.emit fails with its own error, before the queue is asked', async () => {
    await boot(true, {}, ['queue']);
    const { id } = await service.start('em-order', { order: 'A-5' });
    await (await engine()).tick();
    const row = await instance(id);
    // not the queue's OutboxConnectionNotCovered: the step ends before it reaches QueueService.emit()
    expect(pick(row, 'Status', 'Reason')).to.deep.equal({ Status: 'failed', Reason: 'error' });
    expect(pick(row.Error!, 'name', 'step')).to.deep.equal({ name: 'WorkflowOutboxNotConfigured', step: 'placed' });
    expect(await published()).to.deep.equal([]);
  });

  it('a MessageId whose outbox row is dead fails the emit with the conflict of the queue, never as a silent success', async () => {
    await boot(true, { retry: { attempts: 1 } });
    const { id } = await service.start('em-order', { order: 'A-7' }, { id: 'em-7' });
    const r1 = await engine();
    await r1.tick();
    expect((await instance(id)).Status).to.equal('completed');
    const driver = (await DI.resolve(WorkflowConnection)).root;
    // The engine cannot get here by itself: the outbox row and the journal row commit together. This is a journal
    // removed by hand after the relay gave the message up.
    await driver
      .update()
      .in(OUTBOX_TABLE)
      .update({ Status: 'dead' })
      .where({ MessageId: uuidv5('em-7:emit:placed#1', WORKFLOW_NAMESPACE) });
    await driver.del().from('__workflow_step').where('InstanceId', id);
    await WorkflowInstanceModel.update({ Status: 'running', Result: null, FinishedAt: null, ClaimedBy: null, ClaimedUntil: null }).where('Id', id);
    await r1.tick();
    const row = await instance(id);
    expect(pick(row, 'Status', 'Reason')).to.deep.equal({ Status: 'failed', Reason: 'error' });
    expect(pick(row.Error!, 'name', 'step')).to.deep.equal({ name: 'OutboxMessageIdConflict', step: 'placed' });
    expect((await outboxIds()).length).to.equal(1);
    await (await relay()).tick();
    expect(await published()).to.deep.equal([]);
  });

  it("workflow.outbox 'required' fails the engine's boot without the outbox, and with it on another connection", async () => {
    await boot(false, { outbox: 'required' });
    expect(await rejects(Promise.resolve(DI.resolve(WorkflowEngine, [{ replicaId: 'strict' }])))).to.be.instanceOf(WorkflowOutboxNotConfigured);
    await boot(true, { outbox: 'required' }, ['queue']);
    expect(await rejects(Promise.resolve(DI.resolve(WorkflowEngine, [{ replicaId: 'strict' }])))).to.be.instanceOf(WorkflowOutboxNotConfigured);
  });

  it('an engine in an isolating child container works on the Orm of the root, and its disposal leaves the root working', async () => {
    await boot(true, { outbox: 'required' });
    const { root } = await DI.resolve(WorkflowConnection);
    const child = DI.child({ isolateSingletons: true });
    try {
      const own = await child.resolve(WorkflowEngine, [{ replicaId: 'child' }]);
      expect(ormConnection('workflow')).to.equal(root);
      await service.start('em-order', { order: 'A-11' }, { id: 'em-11' });
      await own.tick();
      expect((await instance('em-11')).Status).to.equal('completed');
      expect(await outboxIds()).to.deep.equal([uuidv5('em-11:emit:placed#1', WORKFLOW_NAMESPACE)]);
    } finally {
      await child.dispose();
    }
    expect((await service.start('em-order', { order: 'A-12' })).created).to.equal(true);
  });

  it("runs an emit attempt under a span 'emit <name>', the parent of the queue's create span", async () => {
    const spans = useInMemorySpans();
    try {
      await boot();
      await service.start('em-order', { order: 'A-8' }, { id: 'em-8' });
      await (await engine()).tick();
      const [emit] = spans.byName('emit placed');
      expect(emit.attributes).to.include({ 'spina.workflow.step': 'placed', 'spina.workflow.step_attempt': 1 });
      const [create] = spans.byName('create WfOrderPlaced');
      expect(create.parentSpanContext?.spanId).to.equal(emit.spanContext().spanId);
      expect(spans.byName('step placed')).to.have.length(0);
    } finally {
      await spans.detach();
      await resetTracing();
    }
  });

  it('a step failure after the outbox write rolls the row back with the attempt; the retried attempt writes it once', async () => {
    await boot();
    let failed = false;
    TestFaults.failure = (point, detail) => {
      if (failed || point !== 'workflow.after-step-fn' || detail?.key !== 'emit:placed#1') return undefined;
      failed = true;
      return new Error('the database went away before the journal row');
    };
    const { id } = await service.start('em-order', { order: 'A-9' }, { id: 'em-9' });
    await (await engine()).tick();
    expect(TestFaults.hits).to.include('outbox.after-insert');
    expect(pick(await instance(id), 'Status')).to.deep.equal({ Status: 'running' });
    expect(pick((await stepsOf(id))[0], 'Key', 'Status')).to.deep.equal({ Key: 'emit:placed#1', Status: 'retrying' });
    expect(await outboxIds()).to.deep.equal([]);
    expect(await published()).to.deep.equal([]);
    clock.set(T0 + 60_001);
    await (await engine()).tick();
    expect((await instance(id)).Status).to.equal('completed');
    const messageId = uuidv5('em-9:emit:placed#1', WORKFLOW_NAMESPACE);
    expect(await outboxIds()).to.deep.equal([messageId]);
    await (await relay()).tick();
    expect(await published()).to.deep.equal([messageId]);
  });

  it('runs every emit of ctx.all and ctx.branch in a top-level transaction of its own, never a savepoint', async () => {
    await boot();
    const driver = (await DI.resolve(WorkflowConnection)).root;
    const seen: { depth: number | undefined; tx: object | undefined }[] = [];
    TestFaults.failure = (point) => {
      if (point === 'outbox.after-insert') seen.push({ depth: driver.Transactions.Current?.depth, tx: driver.Transactions.Current });
      return undefined;
    };
    const { id } = await service.start('em-fan-out', { orders: ['B-1', 'B-2'] }, { id: 'em-10' });
    await (await engine()).tick();
    expect((await instance(id)).Status).to.equal('completed');
    expect(seen.map((s) => s.depth)).to.deep.equal([0, 0, 0, 0]);
    expect(new Set(seen.map((s) => s.tx)).size).to.equal(4);
    const keys = (await stepsOf(id)).filter((s) => s.Kind === 'emit').map((s) => s.Key);
    expect(keys).to.have.length(4);
    expect(await outboxIds()).to.have.members(keys.map((key) => uuidv5(`em-10:${key}`, WORKFLOW_NAMESPACE)));
  });

  it('one message object handed to two parallel emits is published twice, once under each id', async () => {
    await boot();
    const { id } = await service.start('em-shared', { orders: ['S-1', 'S-2'] }, { id: 'em-11' });
    await (await engine()).tick();
    expect((await instance(id)).Status).to.equal('completed');
    const keys = (await stepsOf(id)).filter((s) => s.Kind === 'emit').map((s) => s.Key);
    expect(keys).to.have.length(2);
    expect(await outboxIds()).to.have.members(keys.map((key) => uuidv5(`em-11:${key}`, WORKFLOW_NAMESPACE)));
  });

  it('a replay after a crash after the commit does not call the queue again', async () => {
    await boot();
    TestFaults.crashOnce('workflow.after-journal', 'emit:placed');
    const { id } = await service.start('em-order', { order: 'A-12' }, { id: 'em-12' });
    await rejects((await engine('r1')).tick());
    const queue = await DI.resolve(QueueService);
    const emit = queue.emit.bind(queue);
    let calls = 0;
    queue.emit = (message) => {
      calls++;
      return emit(message);
    };
    // a replay that ran the body again would fail the step here instead of hanging on the replay gate
    TestFaults.failure = (point) => (point === 'outbox.after-insert' ? new Error('the replay asked the queue again') : undefined);
    clock.set(T0 + 60_001);
    await (await engine('r2')).tick();
    expect(calls).to.equal(0);
    expect((await instance(id)).Status).to.equal('completed');
  });

  it('a name in queue.outbox.connections that is no ORM connection fails the boot', async () => {
    const err = await rejects(boot(true, {}, ['no-such-connection']));
    expect(err).to.be.instanceOf(InvalidConfiguration);
    expect(err.message).to.contain('no-such-connection');
  });
});
