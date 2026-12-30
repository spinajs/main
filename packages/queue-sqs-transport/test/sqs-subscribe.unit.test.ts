import 'mocha';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';
import { Job, QueueJob, QueueMessageType, type IQueueMessage, type QueueMessage } from '@spinajs/queue';
import type { Constructor } from '@spinajs/di';
import { DLQ, FIFO, recordingClient, STANDARD } from './support/recording-client.js';

chai.use(chaiAsPromised);

class OrderPlaced {}
class OrderShipped {}
class OrderAudited {}

@Job()
class Stamp extends QueueJob {
  public execute(): Promise<void> {
    return Promise.resolve();
  }
}

// taken from a message instance, so the test needs no luxon import of its own
const createdAt = new Stamp().CreatedAt;
const asMessage = (c: object) => c as Constructor<QueueMessage>;
const event = (Name: string): IQueueMessage => ({ Name, Type: QueueMessageType.Event, CreatedAt: createdAt, Persistent: true, Priority: 0, MessageId: 'm-1' });
const ROUTING = {
  OrderAudited: [
    { channel: STANDARD, connection: 'sqs' },
    { channel: DLQ, connection: 'sqs' },
  ],
};

describe('sqs transport: a second handler for one class or queue', () => {
  afterEach(() => DI.clearCache());

  it('subscribes the same handler once, however often it is passed', async () => {
    const c = await recordingClient({ queue: STANDARD });
    const handler = sinon.stub().resolves();
    await c.subscribe(STANDARD, handler);
    await c.subscribe(STANDARD, handler);

    await c.receiveSubscribed(STANDARD, event('OrderPlaced'));
    expect(handler.calledOnce).to.be.true;
  });

  it('refuses a second, different handler for a queue URL, and keeps the first one', async () => {
    const c = await recordingClient({ queue: STANDARD });
    const first = sinon.stub().resolves();
    const second = sinon.stub().resolves();
    await c.subscribe(STANDARD, first);
    await expect(c.subscribe(STANDARD, second)).to.be.rejectedWith(InvalidArgument, /already has a handler/);

    await c.receiveSubscribed(STANDARD, event('OrderPlaced'));
    expect(first.calledOnce).to.be.true;
    expect(second.called).to.be.false;
  });

  it('refuses a second, different handler for a message class, and keeps the first one', async () => {
    const c = await recordingClient({ queue: STANDARD });
    const first = sinon.stub().resolves();
    const second = sinon.stub().resolves();
    await c.subscribe(asMessage(OrderPlaced), first);
    await c.subscribe(asMessage(OrderPlaced), first);
    await expect(c.subscribe(asMessage(OrderPlaced), second)).to.be.rejectedWith(InvalidArgument, /already has a handler/);

    await c.receiveSubscribed(STANDARD, event('OrderPlaced'));
    expect(first.calledOnce).to.be.true;
    expect(second.called).to.be.false;
  });

  it('runs the handlers of two message classes that share one queue URL', async () => {
    const c = await recordingClient({ queue: STANDARD });
    const placed = sinon.stub().resolves();
    const shipped = sinon.stub().resolves();
    await c.subscribe(asMessage(OrderPlaced), placed);
    await c.subscribe(asMessage(OrderShipped), shipped);

    expect(c.subscribedUrls).to.deep.eq([STANDARD]);
    await c.receiveSubscribed(STANDARD, event('OrderPlaced'));
    expect(placed.calledOnce).to.be.true;
    expect(shipped.calledOnce).to.be.true;
  });

  it('registers nothing on any URL of a class it refuses on one of them', async () => {
    const c = await recordingClient({ queue: STANDARD, routing: ROUTING });
    await c.subscribe(asMessage(OrderAudited), sinon.stub().resolves());
    c.unsubscribe(STANDARD);
    await expect(c.subscribe(asMessage(OrderAudited), sinon.stub().resolves())).to.be.rejectedWith(InvalidArgument, /already has a handler/);

    expect(c.subscribedUrls).to.deep.eq([DLQ]);
  });

  it('refuses the second of two subscribes that check the redrive policy at the same time', async () => {
    const c = await recordingClient({ queue: FIFO, options: { retryMode: 'transport' } });
    const first = sinon.stub().resolves();
    const second = sinon.stub().resolves();
    const results = await Promise.allSettled([c.subscribe(asMessage(OrderPlaced), first), c.subscribe(asMessage(OrderPlaced), second)]);
    expect(results.map((r) => r.status)).to.deep.eq(['fulfilled', 'rejected']);

    await c.receiveSubscribed(FIFO, event('OrderPlaced'));
    expect(first.calledOnce).to.be.true;
    expect(second.called).to.be.false;
  });

  it('leaves a message in the queue when its last handler is unsubscribed before it runs', async () => {
    const c = await recordingClient({ queue: STANDARD, options: { retryMode: 'transport' } });
    const handler = sinon.stub().resolves();
    await c.subscribe(asMessage(OrderPlaced), handler);
    await c.receiveSubscribed(STANDARD, event('OrderPlaced'), () => c.unsubscribe(asMessage(OrderPlaced)));

    expect(handler.called).to.be.false;
    expect(c.deleted).to.deep.eq([]);
  });

  it('accepts another handler for a class once the first one is unsubscribed', async () => {
    const c = await recordingClient({ queue: STANDARD });
    const first = sinon.stub().resolves();
    const second = sinon.stub().resolves();
    await c.subscribe(asMessage(OrderPlaced), first);
    c.unsubscribe(asMessage(OrderPlaced));
    await c.subscribe(asMessage(OrderPlaced), second);

    await c.receiveSubscribed(STANDARD, event('OrderPlaced'));
    expect(first.called).to.be.false;
    expect(second.calledOnce).to.be.true;
  });
});

describe('sqs transport: subscribe and dispose', () => {
  afterEach(() => DI.clearCache());

  it('refuses to subscribe once the client is disposed', async () => {
    const c = await recordingClient({ queue: STANDARD });
    await c.dispose();
    await expect(c.subscribe(STANDARD, sinon.stub().resolves())).to.be.rejectedWith(UnexpectedServerError, 'Queue connection sqs is disposed');

    expect(c.subscribedUrls).to.deep.eq([]);
  });

  it('refuses a subscribe that still checks its redrive policy when the client is disposed', async () => {
    const c = await recordingClient({ queue: FIFO, options: { retryMode: 'transport' } });
    const subscribing = c.subscribe(FIFO, sinon.stub().resolves());
    const refused = expect(subscribing).to.be.rejectedWith(UnexpectedServerError, 'Queue connection sqs is disposed');
    await c.dispose();
    await refused;

    expect(c.subscribedUrls).to.deep.eq([]);
  });
});
