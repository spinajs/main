import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { Event, Job, JobModel, QueueEvent, QueueJob, QueueService } from '../src/index.js';
import { MemoryBroker, MemoryQueueClient } from '../src/testing/index.js';

const BROKER = 'consume-orm';
let connections: object[] = [];

class ConsumeOrmConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      db: { Connections: connections },
      queue: {
        default: 'memory',
        routing: {},
        connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: 'jobs', defaultTopicChannel: 'events', options: { broker: BROKER, deferred: true } }],
      },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

const handled: string[] = [];

@Job()
class ConsumedJob extends QueueJob {
  public async execute() {
    handled.push('job');
  }
}

@Event()
class ConsumedEvent extends QueueEvent {}

/** What a worker does at startup when it forgets the Orm. */
async function startQueue(): Promise<{ queue: QueueService; memory: MemoryQueueClient }> {
  await DI.resolve(Configuration);
  const queue = await DI.resolve(QueueService);
  const memory = queue.get('memory');
  if (!(memory instanceof MemoryQueueClient)) throw new Error('the memory connection is not a MemoryQueueClient');
  return { queue, memory };
}

describe('consume() without a resolved Orm', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'queue-consume-orm-'));
    handled.length = 0;
    DI.clearCache();
    DI.register(ConsumeOrmConf).as(Configuration);
  });

  afterEach(async () => {
    await DI.dispose();
    DI.unregister(ConsumeOrmConf);
    MemoryBroker.drop(BROKER);
    connections = [];
    rmSync(dir, { recursive: true, force: true });
  });

  it('runs a delivered job', async () => {
    connections = [{ Driver: 'orm-driver-sqlite', Filename: join(dir, 'queue.db'), Name: 'queue' }];
    await DI.resolve(Configuration);
    await migrateTestDatabase();
    await DI.dispose();

    const { queue, memory } = await startQueue();
    await queue.consume(ConsumedJob);
    const jobId = await ConsumedJob.emit({});
    await memory.deliverAll();

    expect(handled).to.deep.equal(['job']);
    expect((await JobModel.where({ JobId: jobId }).firstOrFail()).Status).to.equal('success');
    expect(DI.has(Orm)).to.equal(true);
  });

  it('leaves the Orm alone for an event, so an app without a database can consume events', async () => {
    const { queue, memory } = await startQueue();
    await queue.consume(ConsumedEvent, async () => {
      handled.push('event');
    });
    await ConsumedEvent.emit({});
    await memory.deliverAll();

    expect(handled).to.deep.equal(['event']);
    expect(DI.has(Orm)).to.equal(false);
  });
});
