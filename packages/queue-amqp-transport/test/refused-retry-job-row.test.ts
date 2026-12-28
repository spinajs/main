import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Job, JobModel, QueueClient, QueueJob, QueueService } from '@spinajs/queue';
import '@spinajs/orm-sqlite';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { expect } from 'chai';
import type { Channel, ConsumeMessage } from 'amqplib';
import { EventEmitter, once } from 'events';
import { AmqpQueueClient } from '../src/connection.js';

/** The amqplib calls a consumer and its retry path make; every publish is refused while `refusePublishes` is set. */
class RefusingChannel extends EventEmitter {
  public consumers = new Map<string, (m: any) => void>();
  public published: string[] = [];
  public acked = 0;
  public nacked = 0;
  public refusePublishes = false;

  public async prefetch() {}
  public async assertQueue(name: string) {
    return { queue: name };
  }
  public async consume(queue: string, onMsg: (m: any) => void) {
    this.consumers.set(queue, onMsg);
    return { consumerTag: 'ct-1' };
  }
  public publish(_exchange: string, routingKey: string, _content: Buffer, _options: any, cb?: (err: any) => void) {
    this.published.push(routingKey);
    cb?.(this.refusePublishes ? new Error('publish refused') : null);
    return true;
  }
  public ack() {
    this.acked++;
  }
  public nack() {
    this.nacked++;
  }
  public async close() {}
}

class RefusingConnection extends EventEmitter {
  public confirm = new RefusingChannel();
  public consume = new RefusingChannel();
  public async createConfirmChannel() {
    return this.confirm;
  }
  public async createChannel() {
    return this.consume;
  }
  public async close() {}
}

let broker: RefusingConnection | undefined;

@PerInstanceCheck()
@Injectable(QueueClient)
export class RefusingAmqpClient extends AmqpQueueClient {
  protected createConnection(): Promise<any> {
    broker = new RefusingConnection();
    return Promise.resolve(broker);
  }

  protected settleMessage(channel: Channel, msg: ConsumeMessage, ack: boolean) {
    super.settleMessage(channel, msg, ack);
    broker!.emit('finished');
  }

  protected requeueLater(channel: Channel, msg: ConsumeMessage, delay: number) {
    super.requeueLater(channel, msg, delay);
    broker!.emit('finished');
  }
}

class RowConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      db: {
        DefaultConnection: 'queue',
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'queue', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
      },
      queue: {
        default: 'amqp-refusing',
        routing: {},
        connections: [{ service: 'RefusingAmqpClient', name: 'amqp-refusing', host: 'localhost', defaultQueueChannel: '/queue/job', defaultTopicChannel: '/topic/default', defaultQueueDeadLetterChannel: '/queue/dlq', retryDelay: 100 }],
      },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

let runs = 0;

@Job()
class RefusedRetryJob extends QueueJob {
  public RetryCount = 2;

  public async execute() {
    runs++;
    throw new Error('boom');
  }
}

const JOB_ID = '7d7e4c1a-1111-4111-8111-111111111111';

describe('amqp transport: refused retry copies and the job row', function () {
  this.timeout(60_000);

  let queue: QueueService;

  beforeEach(async () => {
    runs = 0;
    DI.clearCache();
    DI.register(RowConf).as(Configuration);
    await DI.resolve(Configuration);
    await migrateTestDatabase();
    queue = await DI.resolve(QueueService);
    await queue.consume(RefusedRetryJob);
  });

  afterEach(async () => {
    await queue.dispose();
  });

  it('does not run the job again for a delivery whose retry copy was refused, so the row is not dead from refusals alone', async () => {
    const ch = broker!.consume;
    broker!.confirm.refusePublishes = true;
    const body = { Name: 'RefusedRetryJob', Type: 'JOB', CreatedAt: new Date().toISOString(), JobId: JOB_ID, MessageId: 'm-row', RetryCount: 2, Persistent: true, Priority: 0 };
    const deliver = async () => {
      const finished = once(broker!, 'finished');
      ch.consumers.get('/queue/job')!({ content: Buffer.from(JSON.stringify(body)), properties: { headers: { 'x-spinajs-message-id': 'm-row' }, messageId: 'm-row' }, fields: {} });
      // a broker never redelivers a delivery that is still being handled
      await finished;
    };

    // the redeliveries the broker makes after each requeue, one more than MaxAttempts
    for (let round = 1; round <= 4; round++) await deliver();

    const row = await JobModel.where({ JobId: JOB_ID }).first();
    expect(runs, 'the job ran once; its redeliveries only retried the refused copy').to.equal(1);
    expect(row?.Status).to.equal('retrying');
    expect(row?.Attempt).to.equal(1);
    expect(ch.acked).to.equal(0);
    expect(broker!.confirm.published.every((key) => key === '/queue/job.retry.100')).to.equal(true);

    broker!.confirm.refusePublishes = false;
    await deliver();
    expect(runs).to.equal(1);
    expect(ch.acked).to.equal(1);
  });
});
