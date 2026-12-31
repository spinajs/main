import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { QueueMessageType, type IQueueMessage } from '@spinajs/queue';
import { conformanceRouting, deadLetterBody, describeQueueTransportConformance, EVENT_FAN_OUT_CASE, type TransportHarness } from '@spinajs/queue/testing';
import { DateTime } from 'luxon';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { readMessageAttributes } from '../src/index.js';
import { fakedClient, VISIBILITY_SECONDS, type FakedSqsClient } from './support/fake-sqs.js';
import { STANDARD } from './support/recording-client.js';

async function harness(suffix: '' | '.fifo'): Promise<TransportHarness> {
  const url = (name: string) => `https://sqs.eu-central-1.amazonaws.com/1/${name}${suffix}`;
  const { client, container } = await fakedClient(
    { defaultQueueChannel: url('jobs'), defaultTopicChannel: url('events'), defaultQueueDeadLetterChannel: url('dlq'), options: { retryMode: 'transport' } },
    // every conformance message carries a MessageId, so on FIFO each one is its own group
    conformanceRouting(suffix ? { groupBy: 'MessageId' } : {}),
  );
  let injected = 0;

  return {
    client,
    deliverAll: () => client.idle(),
    async advance(ms) {
      client.Fake.advance(ms);
    },
    async redeliverUnsettled() {
      client.Fake.advance(VISIBILITY_SECONDS * 1000);
    },
    async deadLetters(channel) {
      return client.Fake.stored(channel).map((m) => ({ message: deadLetterBody(m.MessageBody ?? ''), headers: readMessageAttributes(m.MessageAttributes) }));
    },
    async injectRaw(channel, body) {
      client.Fake.put({ QueueUrl: channel, MessageBody: body, ...(suffix ? { MessageGroupId: 'raw', MessageDeduplicationId: `raw-${++injected}` } : {}) });
    },
    dispose: () => container.dispose(),
  };
}

const NO_FAN_OUT = { skip: { [EVENT_FAN_OUT_CASE]: 'SQS has no topic fan-out: one queue per URL, one poll loop per queue' } };
describeQueueTransportConformance('sqs standard (fake SQSClient)', () => harness(''), NO_FAN_OUT);
describeQueueTransportConformance('sqs fifo (fake SQSClient)', () => harness('.fifo'), NO_FAN_OUT);

describe('sqs transport: end of a poll loop', () => {
  const message = (MessageId?: string): IQueueMessage => ({ Name: 'OrderPlaced', Type: QueueMessageType.Job, CreatedAt: DateTime.now(), Persistent: true, Priority: 0, MessageId });
  let client: FakedSqsClient;
  let container: IContainer;

  beforeEach(async () => {
    ({ client, container } = await fakedClient({ defaultQueueChannel: STANDARD }));
  });
  afterEach(() => container.dispose());

  it('unsubscribe() cuts an open long poll, and later messages stay in the queue', async () => {
    await client.subscribe(STANDARD, () => expect.fail('nobody is subscribed'));
    await client.idle();
    expect(client.Fake.openPolls).to.eq(1);

    client.unsubscribe(STANDARD);
    expect(client.Fake.openPolls).to.eq(0);
    await client.emit(message());
    await client.dispose();
    expect(client.Fake.stored(STANDARD)).to.have.length(1);
  });

  /** Emits a message whose handler runs until `release` is called; resolves once it runs. */
  const held = async (c: FakedSqsClient) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await c.subscribe(STANDARD, async () => {
      started.resolve();
      await release.promise;
    });
    await c.emit(message());
    await started.promise;
    return { release: release.resolve };
  };
  const isPending = (p: Promise<unknown>) => Promise.race([p.then(() => false), nextTurn().then(() => true)]);

  it('dispose() waits for the running handler and its delete', async () => {
    const { release } = await held(client);
    const disposed = client.dispose();
    expect(await isPending(disposed)).to.be.true;

    release();
    await disposed;
    expect(client.runningLoops).to.eq(0);
    expect(client.Fake.stored(STANDARD)).to.deep.eq([]);
  });

  it('a handler can emit on its connection while dispose() waits', async () => {
    const started = Promise.withResolvers<void>();
    await client.subscribe(STANDARD, async () => {
      started.resolve();
      await nextTurn();
      await client.emit(message('second'));
    });
    await client.emit(message('first'));
    await started.promise;

    await client.dispose();
    expect(client.Fake.stored(STANDARD).map((m) => (JSON.parse(m.MessageBody ?? '') as IQueueMessage).MessageId)).to.deep.eq(['second']);
  });

  it('dispose() stops waiting after shutdownTimeout and leaves the message in the queue', async () => {
    const limited = await fakedClient({ defaultQueueChannel: STANDARD, shutdownTimeout: 30 });
    const { release } = await held(limited.client);
    const disposed = limited.client.dispose();
    expect(await isPending(disposed)).to.be.true;

    await disposed;
    expect(limited.client.Fake.stored(STANDARD)).to.have.length(1);
    expect(await isPending(limited.client.dispose()), 'a second dispose() waits again').to.be.false;
    release();
    await limited.container.dispose();
  });

  it('dispose() does not wait with a shutdownTimeout of 0', async () => {
    const limited = await fakedClient({ defaultQueueChannel: STANDARD, shutdownTimeout: 0 });
    const { release } = await held(limited.client);
    expect(await isPending(limited.client.dispose())).to.be.false;
    release();
    await limited.container.dispose();
  });
});
