import 'mocha';
import { randomUUID } from 'node:crypto';
import amqp from 'amqplib';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { QueueMessageType, type IMessageRoutingOption, type IQueueMessage } from '@spinajs/queue';
import { CONFORMANCE_MAX_DELAY_MS, conformanceRouting, deadLetterBody, describeQueueTransportConformance, type TransportHarness } from '@spinajs/queue/testing';
import { AmqpQueueClient } from '../../src/connection.js';
import { clientOptions } from '../support/client-options.js';

// Start a broker with:
//   docker run -d --name spinajs-queue-test-rabbitmq -p 127.0.0.1:5672:5672 rabbitmq:3.13
const HOST = process.env.AMQP_HOST ?? 'localhost';
const PORT = process.env.AMQP_PORT ? Number(process.env.AMQP_PORT) : 5672;
const BROKER = `amqp://guest:guest@${HOST}:${PORT}`;
const QUIET_MS = 750;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// a login, not a TCP probe: a broker that listens but refuses guest/guest cannot run the cases either
async function brokerReachable(): Promise<boolean> {
  const connecting = amqp.connect(BROKER);
  const timeout = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('no answer within 2 s')), 2000).unref());
  try {
    const connection = await Promise.race([connecting, timeout]);
    await connection.close();
    return true;
  } catch (err) {
    // a login that answers after the timeout must not stay open
    connecting.then((late) => late.close()).catch(() => undefined);
    // a refused connection is an AggregateError with an empty message; its code says what happened
    const code: unknown = typeof err === 'object' && err !== null ? Reflect.get(err, 'code') : undefined;
    const reason = [err instanceof Error ? err.message : String(err), typeof code === 'string' ? code : ''].filter((part) => part !== '').join(', ');
    console.warn(`amqp on a real broker: skipped, ${BROKER} is not usable (${reason})`);
    return false;
  }
}

function conf(routing: Record<string, IMessageRoutingOption>) {
  return class extends FrameworkConfiguration {
    protected onLoad(): unknown {
      return { queue: { routing }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
    }
  };
}

async function realBrokerHarness(routing: Record<string, IMessageRoutingOption> = conformanceRouting()): Promise<TransportHarness> {
  const id = randomUUID();
  const queue = `/queue/conf-${id}`;
  const topic = `/topic/conf-${id}`;
  const dlq = `${queue}.dlq`;

  DI.clearCache();
  DI.register(conf(routing)).as(Configuration);
  await DI.resolve(Configuration);
  const client = new AmqpQueueClient(clientOptions({ service: 'AmqpQueueClient', name: `conf-${id}`, host: BROKER, defaultQueueChannel: queue, defaultTopicChannel: topic, defaultQueueDeadLetterChannel: dlq }));
  await client.resolve();

  const admin = await amqp.connect(BROKER);
  const channel = await admin.createChannel();

  return {
    client,
    deliverAll: () => sleep(QUIET_MS),
    advance: (ms) => sleep(Math.min(ms, CONFORMANCE_MAX_DELAY_MS + 500)),
    async deadLetters(name) {
      await channel.assertQueue(name, { durable: true });
      const found: { message: IQueueMessage; headers: Record<string, string> }[] = [];
      for (let m = await channel.get(name, { noAck: true }); m; m = await channel.get(name, { noAck: true })) {
        const headers: Record<string, unknown> = m.properties.headers ?? {};
        found.push({ message: deadLetterBody(m.content.toString()), headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, String(value)])) });
      }
      return found;
    },
    async injectRaw(name, body) {
      channel.sendToQueue(name, Buffer.from(body), { persistent: true });
    },
    async dispose() {
      await client.dispose();
      for (const name of [queue, dlq, `${queue}.retry.1000`, `${queue}.retry.${CONFORMANCE_MAX_DELAY_MS}`]) await channel.deleteQueue(name);
      await channel.deleteExchange(topic);
      await admin.close();
    },
  };
}

describe('amqp on a real broker', function () {
  before(async function () {
    if (!(await brokerReachable())) this.skip();
  });

  describeQueueTransportConformance('amqp (rabbitmq)', () => realBrokerHarness());

  it('retries into an expiring retry queue again after the queue expired', async function () {
    this.timeout(120_000);
    const harness = await realBrokerHarness({ RetriedEvent: { maxRetries: 1, onEventFailure: 'retry', backoff: { kind: 'fixed', delayMs: 500 } } });
    try {
      const event = (): IQueueMessage => ({ Name: 'RetriedEvent', Type: QueueMessageType.Event, CreatedAt: DateTime.now(), Persistent: false, Priority: 0, MessageId: randomUUID() });
      let calls = 0;
      await harness.client.subscribe(
        harness.client.Options.defaultTopicChannel ?? '',
        async () => {
          if (++calls % 2 === 1) throw new Error('fails on every first try');
        },
        `expiry-${randomUUID()}`,
      );

      await harness.client.emit(event());
      await sleep(2000);
      expect(calls).to.equal(2);

      // the retry queue of this non-durable subscription has x-expires 60 s
      await sleep(61_000);
      await harness.client.emit(event());
      await sleep(2000);
      expect(calls).to.equal(4);
    } finally {
      await harness.dispose();
    }
  });
});
