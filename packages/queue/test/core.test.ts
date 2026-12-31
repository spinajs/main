import { AsyncLocalStorage } from 'node:async_hooks';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { ConnectionNotFound, InvalidArgument } from '@spinajs/exceptions';
import { DI, Injectable, NewInstance, Constructor } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { v4 as uuidv4 } from 'uuid';
import { DateTime } from 'luxon';
import { QueueJob, QueueEvent, Job, Event, QueueService, JobModel, DefaultJobRetentionService, JobRetentionService, QueueClient, IQueueMessage, IQueueJob, QueueMessage } from './../src/index.js';
import '@spinajs/orm-sqlite';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';

chai.use(chaiAsPromised);

/**
 * In-memory transport that immediately delivers an emitted message to the matching subscriber,
 * so the core consume() path ( dedup, execute, persist ) can be tested without a broker.
 */
@NewInstance()
@Injectable(QueueClient)
class InMemoryQueueClient extends QueueClient {
  public static Subs = new Map<string, (e: IQueueMessage) => Promise<void>>();
  public static Last?: IQueueMessage;

  public async emit(e: IQueueMessage): Promise<void> {
    InMemoryQueueClient.Last = e;
    const cb = InMemoryQueueClient.Subs.get(e.Name);
    if (cb) {
      await cb(e);
    }
  }
  public async subscribe(channelOrMessage: string | Constructor<QueueMessage>, callback: (e: IQueueMessage) => Promise<void>): Promise<void> {
    const key = typeof channelOrMessage === 'string' ? channelOrMessage : channelOrMessage.name;
    InMemoryQueueClient.Subs.set(key, callback);
  }
  public unsubscribe(): void {
    /* noop */
  }
}

class CoreConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      db: {
        DefaultConnection: 'sqlite',
        Connections: [
          { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'queue', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } },
          { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } },
        ],
      },
      queue: {
        default: 'memory',
        routing: {
          RoutedRetryJob: { channel: '/queue/retry', maxRetries: 2 },
          RoutedArrayJob: ['/queue/a', { channel: '/queue/b', maxRetries: 4 }],
          RoutedZeroJob: { channel: '/queue/zero', maxRetries: 0 },
          SplitEvent: [
            { connection: 'memory', channel: '/topic/a' },
            { connection: 'other', channel: '/topic/b' },
          ],
          MisroutedEvent: { connection: 'missing' },
          HalfRoutedEvent: [{ connection: 'memory' }, { connection: 'missing' }],
          DurableMisroutedEvent: { connection: 'missing' },
        },
        connections: [{ service: 'InMemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test' }],
        retention: { service: 'DefaultJobRetentionService', enabled: false },
      },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

@Job()
class SampleJob extends QueueJob {
  public Foo: string;
  public async execute() {
    return 'ok';
  }
}

@Event()
class SampleEvent extends QueueEvent {
  public Bar: string;
}

@Event()
class SplitEvent extends QueueEvent {}

@Event()
class MisroutedEvent extends QueueEvent {}

@Event()
class HalfRoutedEvent extends QueueEvent {}

@Event({ durable: true })
class DurableMisroutedEvent extends QueueEvent {}

@Job()
class LongFailingJob extends QueueJob {
  public async execute() {
    throw new Error('x'.repeat(5000));
  }
}

@Job()
class FailingJob extends QueueJob {
  public async execute() {
    throw new Error('kaboom');
  }
}

@Job()
class RoutedRetryJob extends QueueJob {
  public async execute() {
    return 'ok';
  }
}

@Job()
class RoutedArrayJob extends QueueJob {
  public async execute() {
    return 'ok';
  }
}

@Job()
class RoutedZeroJob extends QueueJob {
  public async execute() {
    return 'ok';
  }
}

@Job()
class ProgressJob extends QueueJob {
  public async execute(progress: (p: number) => Promise<void>) {
    for (let p = 1; p <= 100; p++) {
      await progress(p);
    }
    return 'done';
  }
}

async function q() {
  return DI.resolve(QueueService);
}

/** Inserts a queue_jobs row directly, for retention/purge tests. */
async function seedJob(status: string): Promise<JobModel> {
  const m = new JobModel();
  m.JobId = uuidv4();
  m.Name = 'Seed';
  m.Status = status as any;
  m.Progress = 0;
  m.Attempt = 0;
  m.MaxAttempts = 0;
  m.Connection = 'memory';
  await m.insert();
  return m;
}

describe('queue core - dedup & persistence', function () {
  this.timeout(20000);

  beforeEach(async () => {
    DI.clearCache();
    InMemoryQueueClient.Subs.clear();
    InMemoryQueueClient.Last = undefined;
    DI.register(CoreConnectionConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    const queue = await q();
    await queue.dispose();
  });

  it('emits jobs as persistent by default and events as non-persistent', async () => {
    await q();

    await SampleJob.emit({ Foo: 'x' });
    expect(InMemoryQueueClient.Last!.Persistent, 'job should default to persistent').to.eq(true);

    await SampleEvent.emit({ Bar: 'y' });
    expect(InMemoryQueueClient.Last!.Persistent, 'event should not be persistent').to.not.eq(true);
  });

  it('emits a job instance as persistent unless the caller says otherwise', async () => {
    const queue = await q();

    await queue.emit(new SampleJob());
    expect(InMemoryQueueClient.Last!.Persistent).to.eq(true);

    const optedOut = new SampleJob();
    optedOut.hydrate({ Persistent: false });
    await queue.emit(optedOut);
    expect(InMemoryQueueClient.Last!.Persistent).to.eq(false);
  });

  it('lets the caller override persistence for a job', async () => {
    await q();
    await SampleJob.emit({ Foo: 'x' }, { Persistent: false });
    expect(InMemoryQueueClient.Last!.Persistent).to.eq(false);
  });

  it('executes a job once, then skips duplicate deliveries ( dedup )', async () => {
    const queue = await q();
    const spy = sinon.spy(SampleJob.prototype, 'execute');

    await queue.consume(SampleJob);
    await SampleJob.emit({ Foo: 'x' }); // creates JobModel + delivers -> executes once

    expect(spy.calledOnce).to.be.true;

    const delivered = InMemoryQueueClient.Last!;
    const model = await JobModel.where({ JobId: (delivered as IQueueJob).JobId }).first();
    expect(model.Status).to.eq('success');

    // redeliver the exact same message ( at-least-once duplicate )
    const cb = InMemoryQueueClient.Subs.get('SampleJob')!;
    await cb(delivered);
    await cb(delivered);

    expect(spy.calledOnce, 'duplicate deliveries must not re-execute the job').to.be.true;
  });

  it('stores MaxAttempts ( RetryCount + 1 ) on first receipt', async () => {
    // producer is DB-free: the tracking row ( and its MaxAttempts ) is written by the
    // consumer on first receipt, so drive a delivery via consume() before asserting.
    const queue = await q();
    await queue.consume(SampleJob);
    await SampleJob.emit({ Foo: 'x', RetryCount: 4 } as any);

    const model = await JobModel.where({ JobId: (InMemoryQueueClient.Last as IQueueJob).JobId }).first();
    expect(model.MaxAttempts).to.eq(5);
  });

  it('records failures in LastError ( not Result ) and marks the job dead', async () => {
    const queue = await q();
    await queue.consume(FailingJob);

    // consume rethrows on failure, so emit rejects; the JobModel is updated before the throw
    await expect(FailingJob.emit({} as any)).to.be.rejectedWith('kaboom');

    const model = await JobModel.where({ JobId: (InMemoryQueueClient.Last as IQueueJob).JobId }).first();
    expect(model.Status).to.eq('dead'); // RetryCount 0 -> attempt 1 > 0 -> dead
    expect(model.LastError).to.contain('kaboom');
    expect(model.Result, 'result must not hold the error').to.be.null;
    expect(model.FinishedAt, 'a dead job is finished').to.be.ok;
  });

  it('cuts LastError to its column length', async () => {
    const queue = await q();
    await queue.consume(LongFailingJob);
    await expect(LongFailingJob.emit({} as any)).to.be.rejected;

    const model = await JobModel.where({ JobId: (InMemoryQueueClient.Last as IQueueJob).JobId }).first();
    expect(model.LastError).to.have.lengthOf(1024);
  });

  it('surfaces the insert error when the first-receipt insert fails without a concurrent row', async () => {
    const queue = await q();
    sinon.stub(JobModel.prototype, 'insert').rejects(new Error('db down'));
    await queue.consume(SampleJob);

    await expect(SampleJob.emit({ Foo: 'x' })).to.be.rejectedWith('db down');
  });

  it('builds a fresh message for every delivery', async () => {
    const queue = await q();
    const received: SampleEvent[] = [];
    await queue.consume<SampleEvent>(SampleEvent, async (e) => {
      received.push(e);
    });

    await SampleEvent.emit({ Bar: 'first' });
    await SampleEvent.emit({});

    expect(received[1].Bar, 'a field missing from a later message must not leak from an earlier one').to.be.undefined;
  });

  it('a connection takes only its own channels from an array route', async () => {
    const queue = await q();
    expect(queue.get('memory').getChannelForMessage(SplitEvent)).to.deep.eq(['/topic/a']);
  });

  it('emit, consume and stopConsuming reject with ConnectionNotFound for an unknown connection', async () => {
    const queue = await q();
    const handler = () => Promise.resolve();
    await expect(queue.emit(new MisroutedEvent())).to.be.rejectedWith(ConnectionNotFound, 'missing');
    await expect(queue.consume(MisroutedEvent, handler)).to.be.rejectedWith(ConnectionNotFound, 'missing');
    await expect(queue.stopConsuming(MisroutedEvent)).to.be.rejectedWith(ConnectionNotFound, 'missing');
  });

  it('consume subscribes nowhere when one of the routed connections is unknown', async () => {
    const queue = await q();
    await expect(queue.consume(HalfRoutedEvent, () => Promise.resolve())).to.be.rejectedWith(ConnectionNotFound, 'missing');
    expect(InMemoryQueueClient.Subs.size).to.eq(0);
  });

  it('consume names a missing subscriptionId before an unknown connection', async () => {
    const queue = await q();
    await expect(queue.consume(DurableMisroutedEvent, () => Promise.resolve())).to.be.rejectedWith(InvalidArgument, 'subscriptionId');
  });

  it('keeps a CreatedAt passed to the message constructor', () => {
    const createdAt = DateTime.fromISO('2020-01-01T00:00:00Z');
    expect((new (SampleEvent as any)({ CreatedAt: createdAt }) as SampleEvent).CreatedAt).to.eq(createdAt);
  });

  it('throttles progress DB writes', async () => {
    const queue = await q();
    const updateSpy = sinon.spy(JobModel.prototype, 'update');

    await queue.consume(ProgressJob);
    await ProgressJob.emit({} as any);

    const model = await JobModel.where({ JobId: (InMemoryQueueClient.Last as IQueueJob).JobId }).first();
    expect(model.Progress).to.eq(100); // final always persisted
    expect(model.Status).to.eq('success');
    // 100 progress callbacks must not translate into 100 writes
    expect(updateSpy.callCount, 'progress writes should be throttled').to.be.lessThan(40);
  });

  it('purges terminal jobs older than a cutoff via query scopes', async () => {
    const retention = await DI.resolve(JobRetentionService);

    await seedJob('success');
    await seedJob('dead');
    await seedJob('created'); // active - must survive

    // nothing is older than a past cutoff
    expect(await retention.purgeJobs(DateTime.now().minus({ days: 1 }))).to.eq(0);

    // future cutoff -> all rows are "older"; only terminal ones are purged
    const removed = await retention.purgeJobs(DateTime.now().plus({ days: 1 }));
    expect(removed).to.eq(2);

    const remaining = await JobModel.all();
    expect(remaining).to.have.lengthOf(1);
    expect(remaining[0].Status).to.eq('created');
  });

  it('waits for every connection to finish disposing', async () => {
    const queue = await q();
    const connection = queue.get('memory');
    let closed = false;
    sinon.stub(connection, 'dispose').callsFake(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      closed = true;
    });

    await queue.dispose();

    expect(closed, 'dispose() returned before the connection closed').to.be.true;
  });
});

describe('queue core - routing maxRetries', function () {
  this.timeout(20000);

  beforeEach(async () => {
    DI.clearCache();
    InMemoryQueueClient.Subs.clear();
    InMemoryQueueClient.Last = undefined;
    DI.register(CoreConnectionConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    const queue = await q();
    await queue.dispose();
  });

  async function maxAttemptsOf(job: { emit: (v: any) => Promise<unknown> }, val: Record<string, unknown> = {}) {
    const queue = await q();
    await queue.consume(job as any);
    await job.emit(val);
    const model = await JobModel.where({ JobId: (InMemoryQueueClient.Last as IQueueJob).JobId }).first();
    return model.MaxAttempts;
  }

  it('looks up maxRetries from a single routing entry', async () => {
    const queue = await q();
    const client = queue.get('memory');
    expect(client.getMaxRetriesForMessage(RoutedRetryJob)).to.eq(2);
  });

  it('uses the first array entry that declares maxRetries', async () => {
    const queue = await q();
    expect(queue.get('memory').getMaxRetriesForMessage(RoutedArrayJob)).to.eq(4);
  });

  it('returns undefined for unrouted jobs without warning', async () => {
    const client = (await q()).get('memory');
    const warn = sinon.stub(client['Log'], 'warn');
    expect(client.getMaxRetriesForMessage(SampleJob)).to.be.undefined;
    expect(warn.called).to.be.false;
  });

  it('accepts maxRetries 0', async () => {
    const client = (await q()).get('memory');
    const warn = sinon.stub(client['Log'], 'warn');
    expect(client.getMaxRetriesForMessage(RoutedZeroJob)).to.eq(0);
    expect(warn.called).to.be.false;
  });

  it('defaults RetryCount from routing when the message carries none ( MaxAttempts = maxRetries + 1 )', async () => {
    expect(await maxAttemptsOf(RoutedRetryJob)).to.eq(3);
  });

  it('keeps an explicit RetryCount over the routing default, including 0', async () => {
    expect(await maxAttemptsOf(RoutedRetryJob, { RetryCount: 0 })).to.eq(1);
  });

  it('leaves unrouted jobs at RetryCount 0', async () => {
    expect(await maxAttemptsOf(SampleJob, { Foo: 'x' })).to.eq(1);
  });
});

class RetentionConf extends CoreConnectionConf {
  protected onLoad(): unknown {
    const conf = super.onLoad() as { queue: Record<string, unknown> };
    conf.queue.retention = { service: 'DefaultJobRetentionService', enabled: true, maxAge: 1, interval: 20 };
    return conf;
  }
}

describe('queue core - retention', function () {
  this.timeout(20000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(RetentionConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    const queue = await q();
    await queue.dispose();
  });

  it('runs the configured purge when JobRetentionService was resolved before QueueService', async () => {
    await DI.resolve(JobRetentionService);
    await q();
    await seedJob('success');

    await new Promise((r) => setTimeout(r, 200));

    expect(await JobModel.all()).to.have.lengthOf(0);
  });

  it('purges outside the request and the transaction the service was resolved in', async () => {
    const request = new AsyncLocalStorage<string>();
    const driver = (await DI.resolve(Orm)).Connections.get('queue')!;
    const seen: { request?: string; transaction: boolean }[] = [];
    const purge = sinon.stub(DefaultJobRetentionService.prototype, 'purgeJobs').callsFake(() => {
      seen.push({ request: request.getStore(), transaction: driver.Transactions.Ambient !== undefined });
      return Promise.resolve(0);
    });
    try {
      await request.run('r1', () => driver.transaction(async () => void (await DI.resolve(JobRetentionService))));
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      purge.restore();
    }

    expect(seen[0]).to.deep.eq({ request: undefined, transaction: false });
  });
});
