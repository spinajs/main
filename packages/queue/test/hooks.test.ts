import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Constructor, DI, Injectable, NewInstance, PerInstanceCheck } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { expect } from 'chai';
import { QueueJob, Job, jobOptions, QueueService, JobModel, QueueClient, QueueMessageHook, QueueTrackingHook, IQueueMessage, QueueMessage, PermanentJobFailure, QueueMessageType } from './../src/index.js';
import type { IQueueMessageTarget } from './../src/index.js';
import { runBeforeRelay } from './../src/hook-runner.js';
import '@spinajs/orm-sqlite';
import { MigrationTransactionMode, Orm, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';

chai.use(chaiAsPromised);

@PerInstanceCheck()
@Injectable(QueueClient)
class HookTestQueueClient extends QueueClient {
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

  public async deliver(event: IQueueMessage): Promise<void> {
    for (const cb of this.Callbacks) {
      await cb(event);
    }
  }
}

class HookConf extends FrameworkConfiguration {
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
              Transaction: { Mode: MigrationTransactionMode.PerMigration },
            },
          },
        ],
      },
      queue: {
        default: 'hook-queue',
        routing: {},
        connections: [{ service: 'HookTestQueueClient', name: 'hook-queue', defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test' }],
      },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

const trace: string[] = [];
let failEmit = false;
let failHandle = false;
let refuseForGood = false;

class OuterHook extends QueueMessageHook {
  beforeEmit(message: IQueueMessage): void {
    trace.push('outer.beforeEmit');
    if (failEmit) throw new Error('refused');
    message.Initiator = { type: 'user', id: 'alice' };
  }

  async aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    trace.push('outer.in');
    if (failHandle) throw new Error('refused to handle');
    if (refuseForGood) throw new PermanentJobFailure('refused', 'for good');
    try {
      return await next();
    } finally {
      trace.push('outer.out');
    }
  }
}

class InnerHook extends QueueMessageHook {
  async beforeEmit(): Promise<void> {
    trace.push('inner.beforeEmit');
  }

  async aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    trace.push('inner.in');
    try {
      return await next();
    } finally {
      trace.push('inner.out');
    }
  }
}

@Job()
class PlainJob extends QueueJob {
  public RetryCount = 0;

  public async execute() {
    trace.push('execute');
    return 'done';
  }
}

@Job()
class RetriedJob extends QueueJob {
  public RetryCount = 3;

  public async execute() {
    trace.push('execute');
    return 'done';
  }
}

@Job()
class FailingJob extends QueueJob {
  public RetryCount = 0;

  public async execute(): Promise<string> {
    trace.push('execute');
    throw new Error('boom');
  }

  public async onFailed(): Promise<void> {
    trace.push('onFailed');
  }
}

@Job({ runAs: 'system' })
class SystemJob extends QueueJob {
  public async execute() {
    return 'system';
  }
}

async function client() {
  const queue = await DI.resolve(QueueService);
  return queue.get('hook-queue') as unknown as HookTestQueueClient;
}

function uncacheOwn() {
  DI.uncache(Configuration);
  DI.uncache(Orm);
  DI.uncache(OrmMigrator);
  DI.uncache(OrmMigrationGuard);
  DI.uncache(QueueService);
  DI.uncache(QueueClient);
  DI.uncache(HookTestQueueClient);
  DI.uncache(OuterHook);
  DI.uncache(InnerHook);
  DI.uncache(Array.ofType(QueueMessageHook));
  DI.uncache(QueueMessageHook);
}

describe('queue message hooks', function () {
  this.timeout(15000);

  beforeEach(async () => {
    // every queue suite starts from an empty cache; the previous file leaves Configuration and the transport behind
    DI.clearCache();
    trace.length = 0;
    failEmit = false;
    failHandle = false;
    refuseForGood = false;
    DI.register(HookConf).as(Configuration);
    DI.register(OuterHook).as(QueueMessageHook);
    DI.register(InnerHook).as(QueueMessageHook);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
    // the transport instance outlives a test; start each one with an empty wire
    (await client()).Emitted.length = 0;
  });

  afterEach(async () => {
    DI.unregister(OuterHook);
    DI.unregister(InnerHook);
    uncacheOwn();
  });

  it('@Job() stores only the type; @Job({ runAs }) stores runAs too', () => {
    expect(Reflect.getMetadata('queue:options', PlainJob)).to.deep.equal({ type: 'job' });
    expect(Reflect.getMetadata('queue:options', SystemJob)).to.deep.equal({ type: 'job', runAs: 'system' });
  });

  it('jobOptions returns runAs for a known value and nothing for an unknown one', () => {
    expect(jobOptions(new SystemJob())).to.deep.equal({ runAs: 'system' });
    expect(jobOptions(new PlainJob())).to.deep.equal({});

    @Job({ runAs: 'root' as never })
    class Typo extends QueueJob {
      public async execute() {
        return null;
      }
    }
    expect(jobOptions(new Typo())).to.deep.equal({});
    expect(jobOptions({})).to.deep.equal({});
  });

  it('jobOptions returns access as a list and the resource extractor', () => {
    const resource = (m: { InvoiceId: string }) => ({ type: 'invoice', id: m.InvoiceId });

    @Job({ runAs: 'initiator', access: 'invoice:send', resource })
    class SendInvoice extends QueueJob {
      public async execute() {
        return null;
      }
    }
    expect(jobOptions(new SendInvoice())).to.deep.equal({ runAs: 'initiator', access: ['invoice:send'], resource });
  });

  it('jobOptions returns tenancy for a known value and nothing for an unknown one', () => {
    @Job({ tenancy: 'required' })
    class Billing extends QueueJob {
      public async execute() {
        return null;
      }
    }

    @Job({ tenancy: 'sometimes' as never })
    class Misspelt extends QueueJob {
      public async execute() {
        return null;
      }
    }

    expect(jobOptions(new Billing())).to.deep.equal({ tenancy: 'required' });
    expect(jobOptions(new Misspelt())).to.deep.equal({});
  });

  it("access 'none' needs a reason and leaves nothing to check", () => {
    @Job({ runAs: 'initiator', access: 'none', reason: 'the attachments are checked when they are read' })
    class SendMail extends QueueJob {
      public async execute() {
        return null;
      }
    }

    expect(jobOptions(new SendMail())).to.deep.equal({ runAs: 'initiator' });
    expect(() => Job({ access: 'none' })).to.throw("@Job access 'none' needs a reason");
    expect(() => Job({ access: 'none', reason: ' ' })).to.throw("@Job access 'none' needs a reason");
  });

  it('refuses an empty access list, and reads a malformed one as declared and empty', () => {
    expect(() => Job({ access: [] })).to.throw('@Job access needs a permission');
    expect(() => Job({ access: [''] })).to.throw('@Job access needs a permission');

    class Forged extends QueueJob {
      public async execute() {
        return null;
      }
    }
    Reflect.defineMetadata('queue:options', { type: 'job', access: [42] }, Forged);
    expect(jobOptions(new Forged())).to.deep.equal({ access: [] });
  });

  it('beforeEmit runs for every hook, outermost last, before the transport sees the message', async () => {
    await PlainJob.emit({});

    expect(trace).to.deep.equal(['inner.beforeEmit', 'outer.beforeEmit']);
    const c = await client();
    expect(c.Emitted).to.have.length(1);
    expect(c.Emitted[0].Initiator).to.deep.equal({ type: 'user', id: 'alice' });
  });

  it('nests a hook of a lower order further out and runs its beforeEmit later, whenever it was registered', async () => {
    class EarlyHook extends QueueMessageHook {
      public override readonly order: number = -1;

      beforeEmit(): void {
        trace.push('early.beforeEmit');
      }

      async aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
        trace.push('early.in');
        return next();
      }
    }
    DI.register(EarlyHook).as(QueueMessageHook);
    DI.uncache(Array.ofType(QueueMessageHook));

    try {
      const queue = await DI.resolve(QueueService);
      await queue.consume(PlainJob);
      await PlainJob.emit({});
      const c = await client();
      await c.deliver(c.Emitted[0]);
    } finally {
      DI.unregister(EarlyHook);
      DI.uncache(EarlyHook);
      DI.uncache(Array.ofType(QueueMessageHook));
    }

    expect(trace).to.deep.equal(['inner.beforeEmit', 'outer.beforeEmit', 'early.beforeEmit', 'early.in', 'outer.in', 'inner.in', 'execute', 'inner.out', 'outer.out']);
  });

  it('runs beforeEmit in the reverse of the handle chain, for mixed and for equal orders', async () => {
    abstract class TracedHook extends QueueMessageHook {
      protected abstract readonly label: string;

      beforeEmit(): void {
        trace.push(`${this.label}.beforeEmit`);
      }

      async aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
        trace.push(`${this.label}.in`);
        return next();
      }
    }
    // The DI cache is keyed by class name, so each hook needs a class of its own.
    class LateHook extends TracedHook {
      public override readonly order: number = 5;
      protected readonly label = 'late';
    }
    class LowHook extends TracedHook {
      public override readonly order: number = -1;
      protected readonly label = 'early';
    }
    class PeerHook extends TracedHook {
      protected readonly label = 'peer';
    }
    class LastHook extends TracedHook {
      public override readonly order: number = 5;
      protected readonly label = 'last';
    }
    // Outer and Inner (order 0) were registered first.
    const added: Class<QueueMessageHook>[] = [LateHook, LowHook, PeerHook, LastHook];
    for (const hook of added) DI.register(hook).as(QueueMessageHook);
    DI.uncache(Array.ofType(QueueMessageHook));

    try {
      const queue = await DI.resolve(QueueService);
      await queue.consume(PlainJob);
      await PlainJob.emit({});
      const c = await client();
      await c.deliver(c.Emitted[0]);
    } finally {
      for (const hook of added) {
        DI.unregister(hook);
        DI.uncache(hook);
      }
      DI.uncache(Array.ofType(QueueMessageHook));
    }

    const handled = ['early', 'outer', 'inner', 'peer', 'late', 'last'];
    expect(trace.filter((t) => t.endsWith('.in'))).to.deep.equal(handled.map((n) => `${n}.in`));
    expect(trace.filter((t) => t.endsWith('.beforeEmit'))).to.deep.equal([...handled].reverse().map((n) => `${n}.beforeEmit`));
  });

  it('a throwing beforeEmit makes emit reject and sends nothing', async () => {
    failEmit = true;

    await expect(PlainJob.emit({})).to.be.rejectedWith('refused');

    expect(trace).to.deep.equal(['inner.beforeEmit', 'outer.beforeEmit']);
    const c = await client();
    expect(c.Emitted).to.have.length(0);
  });

  it('aroundHandle wraps execute, first hook outermost, and the result reaches the job row', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});
    trace.length = 0;

    const c = await client();
    await c.deliver(c.Emitted[0]);

    expect(trace).to.deep.equal(['outer.in', 'inner.in', 'execute', 'inner.out', 'outer.out']);
    const row = (await JobModel.all())[0] as JobModel<unknown>;
    expect(row.Status).to.equal('success');
    expect(row.Result).to.equal('done');
  });

  it('the hooks run on the message the consumer hydrated, Initiator included', async () => {
    const seen: unknown[] = [];
    const original = OuterHook.prototype.aroundHandle;
    OuterHook.prototype.aroundHandle = async function <T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
      seen.push(message.Initiator);
      return (await original.call(this, message, next)) as T;
    };

    try {
      const queue = await DI.resolve(QueueService);
      await queue.consume(PlainJob);
      await PlainJob.emit({});
      const c = await client();
      await c.deliver(c.Emitted[0]);
    } finally {
      OuterHook.prototype.aroundHandle = original;
    }

    expect(seen).to.deep.equal([{ type: 'user', id: 'alice' }]);
  });

  it('the consumer copies the Initiator onto the job row on first receipt', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});

    const c = await client();
    await c.deliver(c.Emitted[0]);

    const row = (await JobModel.all())[0] as JobModel<unknown>;
    expect(row.InitiatorType).to.equal('user');
    expect(row.InitiatorId).to.equal('alice');
  });

  it('a redelivery keeps the Initiator of the first receipt', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});

    const c = await client();
    await c.deliver(c.Emitted[0]);
    await c.deliver({ ...c.Emitted[0], Initiator: { type: 'user', id: 'mallory' } });

    const rows = await JobModel.all();
    expect(rows).to.have.length(1);
    expect((rows[0] as JobModel<unknown>).InitiatorId).to.equal('alice');
  });

  it('a throwing aroundHandle fails the job through the normal failure path', async () => {
    failHandle = true;
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});

    const c = await client();
    await expect(c.deliver(c.Emitted[0])).to.be.rejectedWith('refused to handle');

    const row = (await JobModel.all())[0] as JobModel<unknown>;
    expect(row.Status).to.equal('dead');
    expect(row.LastError).to.equal('refused to handle');
    expect(trace).to.not.include('execute');
  });

  it('a hook that refuses for good ends a job with retries left dead after one attempt', async () => {
    refuseForGood = true;
    const queue = await DI.resolve(QueueService);
    await queue.consume(RetriedJob);
    await RetriedJob.emit({});

    const c = await client();
    await expect(c.deliver(c.Emitted[0])).to.be.rejectedWith(PermanentJobFailure, 'refused: for good');

    const row = (await JobModel.all())[0];
    expect(row.MaxAttempts).to.equal(4);
    expect(row.Status).to.equal('dead');
    expect(row.Attempt).to.equal(1);
    expect(row.LastError).to.equal('refused: for good');
    expect(trace).to.not.include('execute');
  });

  it('onFailed runs inside the hook chain', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(FailingJob);
    await FailingJob.emit({});
    trace.length = 0;

    const c = await client();
    await expect(c.deliver(c.Emitted[0])).to.be.rejectedWith('boom');

    expect(trace).to.deep.equal(['outer.in', 'inner.in', 'execute', 'inner.out', 'outer.out', 'outer.in', 'inner.in', 'onFailed', 'inner.out', 'outer.out']);
  });

  describe('registered for some messages', () => {
    const built: string[] = [];
    const asked: IQueueMessageTarget[] = [];

    abstract class BuiltHook extends QueueMessageHook {
      protected abstract readonly label: string;

      constructor() {
        super();
        built.push(new.target.name);
      }

      beforeEmit(): void {
        trace.push(`${this.label}.beforeEmit`);
      }

      async aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
        trace.push(`${this.label}.in`);
        return next();
      }
    }
    class PlainJobHook extends BuiltHook {
      protected readonly label = 'plainOnly';
    }
    class HandleOnlyHook extends BuiltHook {
      protected readonly label = 'handleOnly';
    }
    class EarlyPlainJobHook extends BuiltHook {
      public override readonly order: number = -1;
      protected readonly label = 'earlyPlainOnly';
    }

    @NewInstance()
    class PerMessageHook extends BuiltHook {
      protected readonly label = 'perMessage';
    }

    class RelayRefusingHook extends BuiltHook {
      protected readonly label = 'relayRefusing';

      public override beforeRelay(): Promise<boolean> {
        return Promise.resolve(false);
      }
    }

    const forPlainJob = (t: IQueueMessageTarget) => {
      asked.push(t);
      return t.name === PlainJob.name;
    };
    const added: Class<QueueMessageHook>[] = [PlainJobHook, HandleOnlyHook, EarlyPlainJobHook, PerMessageHook, RelayRefusingHook];

    async function emitAndDeliver(job: typeof PlainJob | typeof RetriedJob) {
      const queue = await DI.resolve(QueueService);
      await queue.consume(job);
      await job.emit({});
      const c = await client();
      await c.deliver(c.Emitted[0]);
    }

    beforeEach(() => {
      built.length = 0;
      asked.length = 0;
    });

    afterEach(() => {
      for (const hook of added) {
        DI.unregister(hook);
        DI.uncache(hook);
      }
      DI.uncache(Array.ofType(QueueMessageHook));
    });

    it('neither builds nor runs a hook whose condition rejects the message', async () => {
      DI.register(PlainJobHook).as(QueueMessageHook, { when: forPlainJob });

      await emitAndDeliver(RetriedJob);

      expect(built).to.deep.equal([]);
      expect(trace).to.deep.equal(['inner.beforeEmit', 'outer.beforeEmit', 'outer.in', 'inner.in', 'execute', 'inner.out', 'outer.out']);
    });

    it('runs a hook registered for the message at its place in the chain, by order and registration', async () => {
      DI.register(PlainJobHook).as(QueueMessageHook, { when: forPlainJob });
      DI.register(EarlyPlainJobHook).as(QueueMessageHook, { when: forPlainJob });

      await emitAndDeliver(PlainJob);

      expect(built).to.have.members(['PlainJobHook', 'EarlyPlainJobHook']);
      expect(trace).to.deep.equal([
        'plainOnly.beforeEmit',
        'inner.beforeEmit',
        'outer.beforeEmit',
        'earlyPlainOnly.beforeEmit',
        'earlyPlainOnly.in',
        'outer.in',
        'inner.in',
        'plainOnly.in',
        'execute',
        'inner.out',
        'outer.out',
      ]);
    });

    it('builds and runs a hook registered for handling only when a message is handled', async () => {
      DI.register(HandleOnlyHook).as(QueueMessageHook, { when: (t: IQueueMessageTarget) => t.phase === 'handle' });

      await PlainJob.emit({});
      expect(built).to.deep.equal([]);

      const queue = await DI.resolve(QueueService);
      await queue.consume(PlainJob);
      const c = await client();
      await c.deliver(c.Emitted[0]);

      expect(built).to.deep.equal(['HandleOnlyHook']);
      expect(trace).to.deep.equal(['inner.beforeEmit', 'outer.beforeEmit', 'outer.in', 'inner.in', 'handleOnly.in', 'execute', 'inner.out', 'outer.out']);
    });

    it('asks the condition once per emit and per handle, with the message name, type and phase', async () => {
      DI.register(PlainJobHook).as(QueueMessageHook, { when: forPlainJob });

      await emitAndDeliver(PlainJob);

      expect(asked).to.deep.equal([
        { name: 'PlainJob', type: QueueMessageType.Job, phase: 'emit' },
        { name: 'PlainJob', type: QueueMessageType.Job, phase: 'handle' },
      ]);
    });

    it('builds a @NewInstance() hook for every emit and every handle', async () => {
      DI.register(PerMessageHook).as(QueueMessageHook);

      await emitAndDeliver(PlainJob);

      expect(built).to.deep.equal(['PerMessageHook', 'PerMessageHook']);
      expect(trace).to.deep.equal(['perMessage.beforeEmit', 'inner.beforeEmit', 'outer.beforeEmit', 'outer.in', 'inner.in', 'perMessage.in', 'execute', 'inner.out', 'outer.out']);
    });

    it('asks only the hooks registered for the relay phase before the outbox relay sends a message', async () => {
      DI.register(RelayRefusingHook).as(QueueMessageHook, { when: (t: IQueueMessageTarget) => t.phase === 'handle' });
      expect(await runBeforeRelay(new PlainJob())).to.equal(true);

      DI.unregister(RelayRefusingHook);
      DI.uncache(Array.ofType(QueueMessageHook));
      DI.register(RelayRefusingHook).as(QueueMessageHook, { when: (t: IQueueMessageTarget) => t.phase === 'relay' });
      expect(await runBeforeRelay(new PlainJob())).to.equal(false);
    });
  });
});

describe('queue without message hooks', function () {
  this.timeout(15000);

  beforeEach(async () => {
    // every queue suite starts from an empty cache; the previous file leaves Configuration and the transport behind
    DI.clearCache();
    trace.length = 0;
    DI.register(HookConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
    // the transport instance outlives a test; start each one with an empty wire
    (await client()).Emitted.length = 0;
  });

  afterEach(async () => {
    uncacheOwn();
  });

  it('emits and executes as before', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});

    const c = await client();
    expect(c.Emitted[0].Initiator).to.equal(undefined);
    await c.deliver(c.Emitted[0]);

    expect(trace).to.deep.equal(['execute']);
    const row = (await JobModel.all())[0] as JobModel<unknown>;
    expect(row.Status).to.equal('success');
    expect(row.InitiatorType ?? null).to.equal(null);
    expect(row.InitiatorId ?? null).to.equal(null);
  });
});

describe('@Job inheritance', () => {
  it('a subclass does not inherit its parent runAs', () => {
    @Job({ runAs: 'system' })
    class Parent extends QueueJob {
      public async execute() {
        return null;
      }
    }
    @Job()
    class Child extends Parent {}

    expect(jobOptions(new Parent())).to.deep.equal({ runAs: 'system' });
    expect(jobOptions(new Child())).to.deep.equal({});
  });
});

let trackingCalls = 0;

class TrackingHook extends QueueTrackingHook {
  async aroundTracking<T>(next: () => Promise<T>): Promise<T> {
    trackingCalls++;
    return next();
  }
}

describe('queue tracking hook', () => {
  beforeEach(async () => {
    DI.clearCache();
    trackingCalls = 0;
    DI.register(HookConf).as(Configuration);
    DI.register(TrackingHook).as(QueueTrackingHook);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('wraps the job row reads and writes', async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(PlainJob);
    await PlainJob.emit({});
    const c = await client();
    await c.deliver(c.Emitted[c.Emitted.length - 1]);

    expect(trackingCalls).to.be.greaterThan(3);
    expect(((await JobModel.all())[0] as JobModel<unknown>).Status).to.equal('success');
  });
});

let failFirst = true;

@Job()
class FlakyJob extends QueueJob {
  public RetryCount = 3;

  public async execute() {
    if (failFirst) throw new Error('first attempt fails');
    trace.push('execute');
    return 'done';
  }
}

describe('queue job owned by another initiator', () => {
  beforeEach(async () => {
    DI.clearCache();
    failFirst = true;
    trace.length = 0;
    DI.register(HookConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
  });

  const firstAttempt = async () => {
    const queue = await DI.resolve(QueueService);
    await queue.consume(FlakyJob);
    await FlakyJob.emit({});
    const c = await client();
    const wire = { ...c.Emitted[c.Emitted.length - 1], Initiator: { type: 'user', id: 'alice' } } as IQueueMessage;
    await c.deliver(wire).catch(() => undefined);
    return { c, wire };
  };

  it('drops a message whose JobId belongs to a row of a different initiator', async () => {
    const { c, wire } = await firstAttempt();
    failFirst = false;
    await c.deliver({ ...wire, Initiator: { type: 'user', id: 'bob' } } as IQueueMessage);

    const row = (await JobModel.all())[0] as JobModel<unknown>;
    expect(trace).to.not.include('execute');
    expect(row.Status).to.equal('retrying');
    expect(row.Attempt).to.equal(1);
  });

  it('runs a redelivery from the same initiator', async () => {
    const { c, wire } = await firstAttempt();
    failFirst = false;
    await c.deliver(wire);

    expect(trace).to.include('execute');
    expect(((await JobModel.all())[0] as JobModel<unknown>).Status).to.equal('success');
  });
});

describe('@Job and @Event inheritance of runAs', () => {
  it('an undecorated subclass of a system job has no runAs', () => {
    @Job({ runAs: 'system' })
    class Parent extends QueueJob {
      public async execute() {
        return null;
      }
    }
    class Child extends Parent {}

    expect(jobOptions(new Child())).to.deep.equal({});
  });
});
