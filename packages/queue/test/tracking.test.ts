import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Constructor, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { NonRetryableError } from '@spinajs/durable';
import { QueueJob, Job, QueueService, JobModel, QueueClient, IQueueMessage, IQueueJob, QueueMessage, IJobFailureContext, PermanentJobFailure, isJob } from './../src/index.js';
import { MemoryBroker, MemoryQueueClient } from './../src/testing/index.js';
import '@spinajs/orm-sqlite';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';

chai.use(chaiAsPromised);

/**
 * Broker-free QueueClient stub. `emit` stashes the wire message; `deliver` replays a
 * message to every registered `subscribe` callback so we can drive `consume` deterministically
 * (including a redelivery of the SAME wire message with the SAME JobId).
 */
@PerInstanceCheck()
@Injectable(QueueClient)
class TestQueueClient extends QueueClient {
  public Emitted: IQueueMessage[] = [];
  private Callbacks: Array<(e: IQueueMessage) => Promise<void>> = [];

  public async emit(event: IQueueMessage): Promise<void> {
    this.Emitted.push(event);
  }

  public async subscribe(_channel: string | Constructor<QueueMessage>, callback: (e: IQueueMessage) => Promise<void>): Promise<void> {
    this.Callbacks.push(callback);
  }

  public unsubscribe(): void {
    this.Callbacks = [];
  }

  /** test helper: replay a wire message to all subscribers (simulates a broker delivery) */
  public async deliver(event: IQueueMessage): Promise<void> {
    for (const cb of this.Callbacks) {
      await cb(event);
    }
  }
}

/**
 * Toggles the `queue.deduplicate` config seen by {@link TrackingConnectionConf}. `undefined` omits the key
 * entirely so the service falls back to its documented default ( true ). Set per-suite in beforeEach.
 */
let CONFIG_DEDUP: boolean | undefined = undefined;

/** Set, `queue.default` is a deferred MemoryQueueClient on this broker, a transport that executes the delivery decision. */
let CONFIG_MEMORY_BROKER: string | undefined = undefined;

class TrackingConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      db: {
        DefaultConnection: 'queue',
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'queue',
            Migration: {
              Table: 'orm_migrations',
              Transaction: {
                Mode: MigrationTransactionMode.PerMigration,
              },
            },
          },
        ],
      },
      queue: {
        default: CONFIG_MEMORY_BROKER ? 'memory' : 'test-queue',
        routing: {},
        ...(CONFIG_DEDUP !== undefined ? { deduplicate: CONFIG_DEDUP } : {}),
        connections: [
          {
            service: 'TestQueueClient',
            name: 'test-queue',
            defaultQueueChannel: '/queue/test',
            defaultTopicChannel: '/topic/test',
          },
          ...(CONFIG_MEMORY_BROKER ? [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/memory', defaultTopicChannel: '/topic/memory', defaultQueueDeadLetterChannel: '/queue/memory.dlq', options: { broker: CONFIG_MEMORY_BROKER, deferred: true } }] : []),
        ],
      },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

@Job()
class TrackedJob extends QueueJob {
  public ShouldFail = false;
  public RetryCount = 2;

  public async execute() {
    if (this.ShouldFail) {
      throw new Error('boom');
    }
    return 'ok';
  }
}

/** Records every onFailed invocation so a test can assert attempt / isFinal per delivery. */
const hookCalls: IJobFailureContext[] = [];

@Job()
class HookedJob extends QueueJob {
  public RetryCount = 1;

  public async execute() {
    throw new Error('boom');
  }

  public async onFailed(_err: unknown, ctx: IJobFailureContext) {
    hookCalls.push(ctx);
  }
}

@Job()
class ThrowingHookJob extends QueueJob {
  public RetryCount = 0;

  public async execute() {
    throw new Error('boom');
  }

  public async onFailed() {
    throw new Error('hook exploded');
  }
}

@Job()
class RefusedJob extends QueueJob {
  public RetryCount = 3;

  public async execute() {
    throw new PermanentJobFailure('access_denied', 'job RefusedJob needs invoice:send on invoice');
  }
}

@Job()
class GivenUpJob extends QueueJob {
  public RetryCount = 3;

  public async execute() {
    throw new NonRetryableError('card expired');
  }
}

// has no toString(), so String() throws on it
const unprintable: unknown = Object.create(null);
const unprintableFailures: unknown[] = [];

@Job()
class UnprintableJob extends QueueJob {
  public RetryCount = 0;

  public async execute(): Promise<void> {
    throw unprintable;
  }

  public async onFailed(err: unknown) {
    unprintableFailures.push(err);
  }
}

async function q() {
  return DI.resolve(QueueService);
}

async function client() {
  const queue = await DI.resolve(QueueService);
  return queue.get('test-queue') as unknown as TestQueueClient;
}

describe('queue tracking (producer generates JobId, consumer find-or-create)', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    CONFIG_DEDUP = undefined; // default ( dedup on )
    hookCalls.length = 0;
    DI.register(TrackingConnectionConf).as(Configuration);

    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    const queue = await q();
    await queue.dispose();
  });

  it('emit does not write a queue_jobs row (producer is DB-free)', async () => {
    const before = (await JobModel.all()).length;

    await TrackedJob.emit({});

    const after = (await JobModel.all()).length;
    expect(after).to.equal(before);
    expect(after).to.equal(0);

    // message was actually produced to the transport
    const c = await client();
    expect(c.Emitted.length).to.equal(1);
    expect((c.Emitted[0] as any).JobId).to.be.a('string');
  });

  it('consume creates the row on first receipt and runs execute()', async () => {
    const queue = await q();
    await queue.consume(TrackedJob);
    await TrackedJob.emit({});

    const c = await client();
    const wire = c.Emitted[0];
    await c.deliver(wire);

    const rows = await JobModel.all();
    expect(rows.length).to.equal(1);

    const row = rows[0] as JobModel<unknown>;
    expect(row.JobId).to.equal((wire as any).JobId);
    expect(row.Name).to.equal('TrackedJob');
    expect(row.Status).to.equal('success');
    expect(row.Result).to.equal('ok');
    expect(row.Progress).to.equal(100);
  });

  it('a redelivery updates the existing row and bumps Attempt on failure (one row, not two)', async () => {
    const queue = await q();
    await queue.consume(TrackedJob);
    await TrackedJob.emit({ ShouldFail: true });

    const c = await client();
    const wire = c.Emitted[0];

    // first receipt: inserts row, execute throws -> Attempt 1
    await expect(c.deliver(wire)).to.be.rejectedWith('boom');
    // redelivery of the SAME wire message (same JobId): updates the row, execute throws -> Attempt 2
    await expect(c.deliver(wire)).to.be.rejectedWith('boom');

    const rows = await JobModel.all();
    expect(rows.length).to.equal(1); // NOT two rows

    const row = rows[0] as JobModel<unknown>;
    expect(row.JobId).to.equal((wire as any).JobId);
    expect(row.Attempt).to.equal(2);
    expect(['retrying', 'dead']).to.include(row.Status);
  });

  it('emit() returns the JobId and it matches the wire message; no row is created by emit alone', async () => {
    const jobId = await TrackedJob.emit({});
    expect(jobId, 'emit returns the generated JobId').to.be.a('string');

    const c = await client();
    expect(c.Emitted.length).to.equal(1);
    expect((c.Emitted[0] as any).JobId).to.equal(jobId);

    // producer is DB-free - only the consumer writes the tracking row
    expect((await JobModel.all()).length).to.equal(0);
  });

  it('persists MaxAttempts ( RetryCount + 1 ) on first receipt', async () => {
    const queue = await q();
    await queue.consume(TrackedJob);
    await TrackedJob.emit({ RetryCount: 3 });

    const c = await client();
    const wire = c.Emitted[0];
    await c.deliver(wire);

    const row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.MaxAttempts).to.equal(4);
  });

  it('transitions retrying -> dead across redeliveries using the dispatch-time limit', async () => {
    const queue = await q();
    await queue.consume(TrackedJob);
    await TrackedJob.emit({ ShouldFail: true, RetryCount: 1 });

    const c = await client();
    const wire = c.Emitted[0];

    // first receipt: attempt 1 of maxAttempts 2 -> still retrying
    await expect(c.deliver(wire)).to.be.rejectedWith('boom');
    let row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.Status).to.equal('retrying');
    expect(row.Attempt).to.equal(1);
    expect(row.MaxAttempts).to.equal(2);

    // redelivery: attempt 2 exceeds the limit -> dead
    await expect(c.deliver(wire)).to.be.rejectedWith('boom');
    row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(2);
  });

  it('dedup ON ( default ): a redelivery of a succeeded job is skipped ( execute runs once )', async () => {
    const queue = await q();
    const spy = sinon.spy(TrackedJob.prototype, 'execute');

    await queue.consume(TrackedJob);
    await TrackedJob.emit({});

    const c = await client();
    const wire = c.Emitted[0];

    await c.deliver(wire); // executes, marks success
    await c.deliver(wire); // duplicate - must be skipped

    expect(spy.callCount, 'execute must run exactly once').to.equal(1);

    const row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.Status).to.equal('success');
  });

  // a broker's scheduler hands out the same body, so the same JobId, on every repeat
  for (const [kind, schedule] of [
    ['cron', { ScheduleCron: '0 6 * * *' }],
    ['period', { SchedulePeriod: 60_000, ScheduleRepeat: 3 }],
  ] as const) {
    it(`dedup ON: every repeat of a ${kind} job runs, on one row`, async () => {
      const queue = await q();
      const spy = sinon.spy(TrackedJob.prototype, 'execute');

      await queue.consume(TrackedJob);
      const jobId = await TrackedJob.emit({ ...schedule });

      const c = await client();
      await c.deliver(c.Emitted[0]);
      await c.deliver(c.Emitted[0]);

      expect(spy.callCount).to.equal(2);
      const rows = await JobModel.all();
      expect(rows.map((r) => [r.JobId, r.Status])).to.deep.equal([[jobId, 'success']]);
    });
  }

  it('a repeat after a dead run starts with all its attempts', async () => {
    const queue = await q();
    hookCalls.length = 0;

    await queue.consume(HookedJob);
    const jobId = await HookedJob.emit({ ScheduleCron: '0 6 * * *' });

    const c = await client();
    for (let i = 0; i < 3; i++) await expect(c.deliver(c.Emitted[0])).to.be.rejectedWith('boom');

    expect(hookCalls.map((x) => [x.attempt, x.isFinal])).to.deep.equal([
      [1, false],
      [2, true],
      [1, false],
    ]);
    const row = await JobModel.where({ JobId: jobId }).firstOrFail();
    expect(row.Status).to.equal('retrying');
    expect(row.Attempt).to.equal(1);
  });

  it('dedup ON: a redelivery of a job with only a ScheduleDelay is skipped', async () => {
    const queue = await q();
    const spy = sinon.spy(TrackedJob.prototype, 'execute');

    await queue.consume(TrackedJob);
    await TrackedJob.emit({ ScheduleDelay: 1000 });

    const c = await client();
    await c.deliver(c.Emitted[0]);
    await c.deliver(c.Emitted[0]);

    expect(spy.callCount).to.equal(1);
  });

  it('onFailed is called per failure with correct attempt / isFinal', async () => {
    const queue = await q();
    await queue.consume(HookedJob);
    await HookedJob.emit({});

    const c = await client();
    const wire = c.Emitted[0];

    await expect(c.deliver(wire)).to.be.rejectedWith('boom'); // attempt 1, retrying
    await expect(c.deliver(wire)).to.be.rejectedWith('boom'); // attempt 2, dead

    expect(hookCalls.length).to.equal(2);

    expect(hookCalls[0].attempt).to.equal(1);
    expect(hookCalls[0].maxAttempts).to.equal(2);
    expect(hookCalls[0].isFinal).to.equal(false);
    expect(hookCalls[0].jobId).to.equal((wire as any).JobId);

    expect(hookCalls[1].attempt).to.equal(2);
    expect(hookCalls[1].isFinal).to.equal(true);
  });

  it('a throwing onFailed does not change job status and does not prevent the consumer rethrow', async () => {
    const queue = await q();
    await queue.consume(ThrowingHookJob);
    await ThrowingHookJob.emit({});

    const c = await client();
    const wire = c.Emitted[0];

    // RetryCount 0 -> first failure is final ( dead ); the throwing hook must not mask 'boom'
    await expect(c.deliver(wire)).to.be.rejectedWith('boom');

    const row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(1);
    expect(row.LastError).to.contain('boom');
  });

  it('records a failure whose thrown value cannot be turned into text, and hands that value on', async () => {
    const queue = await q();
    await queue.consume(UnprintableJob);
    await UnprintableJob.emit({});

    const c = await client();
    const emitted = c.Emitted[0];
    const thrown: unknown = await c.deliver(emitted).then(
      () => undefined,
      (err: unknown) => err,
    );

    const row = await JobModel.where({ JobId: isJob(emitted) ? emitted.JobId : '' }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.LastError).to.equal('[object Object]');
    expect(unprintableFailures).to.have.lengthOf(1);
    expect(unprintableFailures[0] === unprintable).to.equal(true);
    expect(thrown === unprintable).to.equal(true);
  });

  it('marks a job dead on its first PermanentJobFailure, whatever retries are left', async () => {
    const queue = await q();
    await queue.consume(RefusedJob);
    await RefusedJob.emit({});

    const c = await client();
    await expect(c.deliver(c.Emitted[0])).to.be.rejectedWith(PermanentJobFailure, 'access_denied: job RefusedJob needs invoice:send on invoice');

    const row = await JobModel.where({ JobId: (c.Emitted[0] as IQueueJob).JobId }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(1);
    expect(row.LastError).to.equal('access_denied: job RefusedJob needs invoice:send on invoice');
  });

  it('marks a job dead on its first NonRetryableError, whatever retries are left', async () => {
    const queue = await q();
    await queue.consume(GivenUpJob);
    await GivenUpJob.emit({});

    const c = await client();
    const emitted = c.Emitted[0];
    await expect(c.deliver(emitted)).to.be.rejectedWith(NonRetryableError, 'card expired');

    const row = await JobModel.where({ JobId: isJob(emitted) ? emitted.JobId : '' }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(1);
  });
});

describe('queue dedup OFF ( queue.deduplicate: false )', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    CONFIG_DEDUP = false;
    DI.register(TrackingConnectionConf).as(Configuration);

    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    const queue = await q();
    await queue.dispose();
  });

  it('re-executes a succeeded job on redelivery when dedup is disabled', async () => {
    const queue = await q();
    const spy = sinon.spy(TrackedJob.prototype, 'execute');

    await queue.consume(TrackedJob);
    await TrackedJob.emit({});

    const c = await client();
    const wire = c.Emitted[0];

    await c.deliver(wire);
    await c.deliver(wire);

    expect(spy.callCount, 'dedup off -> execute runs on every delivery').to.equal(2);

    const row = await JobModel.where({ JobId: (wire as any).JobId }).firstOrFail();
    expect(row.Status).to.equal('success');
  });
});

describe('queue tracking on a transport that executes the delivery decision', function () {
  this.timeout(15000);
  let brokerSeq = 0;

  beforeEach(async () => {
    DI.clearCache();
    CONFIG_DEDUP = undefined;
    CONFIG_MEMORY_BROKER = `tracking-${++brokerSeq}`;
    DI.register(TrackingConnectionConf).as(Configuration);

    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    const queue = await q();
    await queue.dispose();
    if (CONFIG_MEMORY_BROKER) MemoryBroker.drop(CONFIG_MEMORY_BROKER);
    CONFIG_MEMORY_BROKER = undefined;
  });

  it('dead-letters a NonRetryableError job on its first failure, and its row ends dead', async () => {
    const queue = await q();
    const memory = queue.get('memory');
    if (!(memory instanceof MemoryQueueClient)) throw new Error('the memory connection is not a MemoryQueueClient');
    const spy = sinon.spy(GivenUpJob.prototype, 'execute');

    await queue.consume(GivenUpJob);
    const jobId = await GivenUpJob.emit({});
    await memory.deliverAll();
    await memory.deliverAll();

    expect(spy.callCount, 'not retried, although RetryCount is 3').to.equal(1);
    expect(memory.deadLettered.map((d) => [d.channel, isJob(d.message) ? d.message.JobId : undefined])).to.deep.equal([['/queue/memory.dlq', jobId]]);
    const row = await JobModel.where({ JobId: jobId }).firstOrFail();
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(1);
  });
});
