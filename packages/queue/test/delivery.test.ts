import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { DI, type ContainerSnapshot } from '@spinajs/di';
import { NonRetryableError } from '@spinajs/durable';
import { InvalidArgument } from '@spinajs/exceptions';
import { IdempotencyInFlight } from '@spinajs/idempotency';
import {
  backoffDelay,
  BlackHoleQueueClient,
  decideDelivery,
  Event,
  forcedCountOf,
  isNonRetryableFailure,
  isQueueRedelivery,
  parseQueueMessage,
  PermanentJobFailure,
  QueueEvent,
  QueueHeaders,
  QueueMessageType,
  queueRedelivery,
  RedeliverLater,
  resolveDeliveryPolicy,
  retryCountOf,
  UnparseableMessageError,
  unparseableMessage,
  withoutTransportHeaders,
  type DeliveryDecision,
  type DeliveryPolicy,
  type IQueueConnectionOptions,
  type IQueueJob,
  type IQueueMessage,
} from '../src/index.js';

chai.use(chaiAsPromised);
const { expect } = chai;

@Event()
class Shipped extends QueueEvent {}

let routing: Record<string, unknown> = {};
let connections: Record<string, unknown> = { default: 'bh', connections: [] };
let beforeConfigure: ContainerSnapshot | undefined;

const LOGGER = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

// One class at module level: DI keeps the first class registered under a name.
class DeliveryConf extends FrameworkConfiguration {
  // the file sources would load the config of every installed @spinajs package on each boot
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { queue: { ...connections, routing }, logger: LOGGER };
  }
}

class NoRoutingConf extends DeliveryConf {
  protected onLoad(): unknown {
    return { queue: connections, logger: LOGGER };
  }
}

// DI.clearCache() keeps a registered configuration schema, so each configuration starts from a snapshot taken before it
async function reset(): Promise<void> {
  if (beforeConfigure) {
    await DI.restore(beforeConfigure);
    beforeConfigure = undefined;
  }
  DI.clearCache();
}

async function configure(value: Record<string, unknown>, queue: Record<string, unknown> = { default: 'bh', connections: [] }): Promise<Configuration> {
  await reset();
  beforeConfigure = DI.snapshot();
  routing = value;
  connections = queue;
  DI.register(DeliveryConf).as(Configuration);
  return DI.resolve(Configuration);
}

async function clientWith(value: Record<string, unknown>, options: Partial<IQueueConnectionOptions> = {}): Promise<BlackHoleQueueClient> {
  await configure(value);
  return new BlackHoleQueueClient({ name: 'bh', service: 'BlackHoleQueueClient', ...options });
}

const job = (extra: Partial<IQueueMessage> = {}): IQueueMessage => ({ Name: 'SendInvoice', Type: QueueMessageType.Job, CreatedAt: DateTime.fromMillis(0), Persistent: true, Priority: 0, MessageId: 'm-1', ...extra });
const event = (extra: Partial<IQueueMessage> = {}): IQueueMessage => job({ Name: 'InvoiceSent', Type: QueueMessageType.Event, ...extra });
const policy = (extra: Partial<DeliveryPolicy> = {}): DeliveryPolicy => ({ maxRetries: 2, backoff: { kind: 'exponential', delayMs: 1000 }, deadLetterChannel: '/queue/dlq', onEventFailure: 'drop', ...extra });

describe('parseQueueMessage', () => {
  const headers = { [QueueHeaders.MessageId]: 'from-header', [QueueHeaders.RetryCount]: 2, 'x-death': [{ count: 1 }] };
  const idOf = (body: object, brokerId?: string) => parseQueueMessage(JSON.stringify(body), headers, brokerId).MessageId;

  it('takes the MessageId from the body, then from the broker, then from the header', () => {
    expect(idOf({ MessageId: 'from-body' }, 'from-broker')).to.equal('from-body');
    expect(idOf({}, 'from-broker')).to.equal('from-broker');
    expect(idOf({})).to.equal('from-header');
  });

  it("merges the broker's standard headers over the body's and leaves the others out", () => {
    const { Headers } = parseQueueMessage(JSON.stringify({ Headers: { 'x-app': 'a', [QueueHeaders.RetryCount]: '9' } }), headers);
    expect(Headers).to.deep.equal({ 'x-app': 'a', [QueueHeaders.MessageId]: 'from-header', [QueueHeaders.RetryCount]: '2' });
  });

  it('adds no MessageId, Headers or CreatedAt the message does not have', () => {
    expect(parseQueueMessage('{"Name":"SendInvoice"}', undefined)).to.deep.equal({ Name: 'SendInvoice' });
  });

  it('throws UnparseableMessageError for a body that is not a JSON object', () => {
    for (const body of ['', '{not json', 'null', '5', '"text"', '[]']) expect(() => parseQueueMessage(body, undefined), body).to.throw(UnparseableMessageError, /^unparseable message body: /);
  });
});

describe('decideDelivery', () => {
  it('retries a job with growing x-retry-count and exponential delay', () => {
    expect(decideDelivery(job(), 0, new Error('boom'), policy())).to.deep.equal({ action: 'retry', attempt: 1, delayMs: 1000, headers: { [QueueHeaders.MessageId]: 'm-1', [QueueHeaders.Error]: 'boom', [QueueHeaders.RetryCount]: '1' } });
    expect(decideDelivery(job(), 1, new Error('boom'), policy())).to.include({ action: 'retry', attempt: 2, delayMs: 2000 });
  });

  it('dead-letters an exhausted job with its headers', () => {
    expect(decideDelivery(job(), 2, new Error('boom'), policy())).to.deep.equal({ action: 'dead-letter', channel: '/queue/dlq', reason: 'exhausted', headers: { [QueueHeaders.MessageId]: 'm-1', [QueueHeaders.Error]: 'boom', [QueueHeaders.RetryCount]: '2' } });
  });

  it('dead-letters NonRetryableError and PermanentJobFailure on the first failure', () => {
    expect(decideDelivery(job(), 0, new NonRetryableError('no'), policy())).to.include({ action: 'dead-letter', reason: 'non-retryable' });
    expect(decideDelivery(job(), 0, new PermanentJobFailure('denied', 'no access'), policy())).to.include({ action: 'dead-letter', reason: 'non-retryable' });
  });

  it('matches NonRetryableError by name across package copies', () => {
    const foreign = new Error('no');
    foreign.name = 'NonRetryableError';
    expect(decideDelivery(job(), 0, foreign, policy())).to.include({ reason: 'non-retryable' });
  });

  it('drops a failed event by default and retries it with onEventFailure retry', () => {
    expect(decideDelivery(event(), 0, new Error('boom'), policy())).to.deep.equal({ action: 'ack', dropped: true, reason: 'boom' });
    expect(decideDelivery(event(), 0, new Error('boom'), policy({ onEventFailure: 'retry' }))).to.include({ action: 'retry', attempt: 1 });
  });

  it('dead-letters an event exhausted under onEventFailure retry', () => {
    expect(decideDelivery(event(), 2, new Error('boom'), policy({ onEventFailure: 'retry' }))).to.include({ action: 'dead-letter', reason: 'exhausted', channel: '/queue/dlq' });
  });

  it("forces a retry for the queue's own RedeliverLater whatever the policy, attempt unchanged", () => {
    const d = decideDelivery(event(), 99, queueRedelivery(5000, new Error('claim failed')), policy({ maxRetries: 0 }));
    expect(d).to.include({ action: 'retry', attempt: 99, delayMs: 5000, forced: true });
    expect(d.action === 'retry' && d.headers[QueueHeaders.RetryCount]).to.equal('99');
  });

  it("counts a handler's own RedeliverLater as a retry with its delay, whatever onEventFailure says", () => {
    const own = new RedeliverLater(5000);
    expect(isQueueRedelivery(own)).to.equal(false);
    expect(decideDelivery(event(), 0, own, policy())).to.deep.equal({ action: 'retry', attempt: 1, delayMs: 5000, headers: { [QueueHeaders.MessageId]: 'm-1', [QueueHeaders.Error]: 'redeliver in 5000 ms', [QueueHeaders.RetryCount]: '1' } });
    expect(decideDelivery(event(), 2, own, policy())).to.deep.equal({ action: 'dead-letter', channel: '/queue/dlq', reason: 'exhausted', headers: { [QueueHeaders.MessageId]: 'm-1', [QueueHeaders.Error]: 'redeliver in 5000 ms', [QueueHeaders.RetryCount]: '2' } });
    // a route without maxRetries dead-letters the first throw, under the default drop too
    expect(decideDelivery(event(), 0, own, policy({ maxRetries: 0 }))).to.include({ action: 'dead-letter', reason: 'exhausted' });
    // a job counts it as its tracking row does
    expect(decideDelivery(job(), 1, own, policy())).to.include({ action: 'retry', attempt: 2, delayMs: 5000 });
    expect(decideDelivery(job(), 2, own, policy())).to.include({ action: 'dead-letter', reason: 'exhausted' });
  });

  it('tells the queue-owned RedeliverLater by its source, also one made by another copy of the package', () => {
    expect(isQueueRedelivery(queueRedelivery(0, undefined))).to.equal(true);
    expect(queueRedelivery(0, undefined).source).to.equal('queue');
    expect(new RedeliverLater(10).source).to.equal('handler');
    expect(isQueueRedelivery(new RedeliverLater(10))).to.equal(false);
    // another copy's subclass: the class marker of RedeliverLater and a source of 'queue'
    expect(isQueueRedelivery(Object.assign(new RedeliverLater(10), { source: 'queue' }))).to.equal(true);
    // a lookalike without the class marker
    expect(isQueueRedelivery(Object.assign(new Error('redeliver in 10 ms'), { name: 'RedeliverLater', delayMs: 10, source: 'queue' }))).to.equal(false);
  });

  it("decides a handler's own IdempotencyInFlight by the retry policy, never as a forced redelivery", () => {
    const own = new IdempotencyInFlight(5000);
    const jobPolicy = policy({ maxRetries: 1 });
    expect(decideDelivery(job(), 0, own, jobPolicy)).to.deep.include({ action: 'retry', attempt: 1, delayMs: 1000 });
    expect(decideDelivery(job(), 0, own, jobPolicy)).to.not.have.property('forced');
    expect(decideDelivery(job(), 1, own, jobPolicy)).to.include({ action: 'dead-letter', reason: 'exhausted' });
    expect(decideDelivery(event(), 0, own, jobPolicy)).to.include({ action: 'ack', dropped: true });
    expect(decideDelivery(event(), 1, own, policy({ maxRetries: 1, onEventFailure: 'retry' }))).to.include({ action: 'dead-letter', reason: 'exhausted' });
  });

  it('takes only the RedeliverLater itself as a redelivery, not an error that carries one as its cause', () => {
    const wrapped = new Error('handler failed', { cause: new RedeliverLater(5000) });
    expect(decideDelivery(job(), 2, wrapped, policy())).to.include({ action: 'dead-letter', reason: 'exhausted' });
    const lookalike = Object.assign(new Error('redeliver in 5000 ms'), { name: 'RedeliverLater', delayMs: 5000 });
    expect(decideDelivery(job(), 2, lookalike, policy())).to.include({ action: 'dead-letter', reason: 'exhausted' });
  });

  it('dead-letters an unparseable body to the policy channel', () => {
    expect(decideDelivery(unparseableMessage(), 0, new UnparseableMessageError(new SyntaxError('bad json')), policy())).to.include({ action: 'dead-letter', reason: 'unparseable', channel: '/queue/dlq' });
  });

  it('refuses to decide a crash', () => {
    const crash = Object.assign(new Error('dead'), { crash: true });
    expect(() => decideDelivery(job(), 0, crash, policy())).to.throw(InvalidArgument, /crash/);
    expect(() => decideDelivery(job(), 0, Object.assign(new RedeliverLater(10), { crash: true }), policy())).to.throw(InvalidArgument, /crash/);
  });

  it('cuts x-error at 1024 characters', () => {
    const d = decideDelivery(job(), 0, new Error('x'.repeat(5000)), policy());
    expect(d.action === 'retry' && d.headers[QueueHeaders.Error].length).to.equal(1024);
  });

  it('leaves x-spinajs-message-id out when the message has none', () => {
    const d = decideDelivery(job({ MessageId: undefined }), 0, new Error('boom'), policy());
    expect(d.action === 'retry' && d.headers).to.deep.equal({ [QueueHeaders.Error]: 'boom', [QueueHeaders.RetryCount]: '1' });
  });

  it('caps an exponential delay at maxDelayMs and keeps a fixed one', () => {
    expect(backoffDelay({ kind: 'exponential', delayMs: 1000, maxDelayMs: 3000 }, 5)).to.equal(3000);
    expect(backoffDelay({ kind: 'fixed', delayMs: 700 }, 5)).to.equal(700);
    expect(backoffDelay({ kind: 'exponential', delayMs: 0 }, 3)).to.equal(0);
  });

  it('keeps every backoff delay a whole number of milliseconds a timer can wait', () => {
    const timerLimit = 2 ** 31 - 1;
    expect(backoffDelay({ kind: 'exponential', delayMs: 0 }, 1025)).to.equal(0);
    expect(backoffDelay({ kind: 'exponential', delayMs: 0, maxDelayMs: 50 }, 1025)).to.equal(0);
    expect(backoffDelay({ kind: 'exponential', delayMs: 1000 }, 22)).to.equal(1000 * 2 ** 21);
    expect(backoffDelay({ kind: 'exponential', delayMs: 1000 }, 23)).to.equal(timerLimit);
    expect(backoffDelay({ kind: 'exponential', delayMs: 1000 }, 1100)).to.equal(timerLimit);
    expect(decideDelivery(job(), 1100, new Error('boom'), policy({ maxRetries: 2000, backoff: { kind: 'exponential', delayMs: 0 } }))).to.include({ action: 'retry', delayMs: 0 });
  });

  it("keeps a RedeliverLater's delay a whole number of milliseconds a timer can wait", () => {
    const delayOf = (delayMs: number) => {
      const d = decideDelivery(event(), 0, new RedeliverLater(delayMs), policy());
      return d.action === 'retry' ? d.delayMs : undefined;
    };
    expect(delayOf(Number.NaN)).to.equal(0);
    expect(delayOf(-5)).to.equal(0);
    expect(delayOf(12.6)).to.equal(13);
    expect(delayOf(Number.POSITIVE_INFINITY)).to.equal(2 ** 31 - 1);
  });

  it('writes the text of what was thrown into x-error', () => {
    const texts = [new Error('boom'), new RangeError(''), 'just text', undefined, null, 404].map((error) => {
      const d = decideDelivery(job(), 0, error, policy());
      return d.action === 'retry' && d.headers[QueueHeaders.Error];
    });
    expect(texts).to.deep.equal(['boom', 'RangeError', 'just text', 'undefined', 'null', '404']);
    expect([new Error('bad json'), 'bad json'].map((cause) => new UnparseableMessageError(cause).message)).to.deep.equal(Array(2).fill('unparseable message body: bad json'));
  });

  it('decides a rejection value that cannot be turned into text', () => {
    const throwingMessage = new Error('hidden');
    Object.defineProperty(throwingMessage, 'message', {
      get() {
        throw new Error('getter');
      },
    });
    const throwingText = {
      toString() {
        throw new Error('toString');
      },
    };
    for (const [value, text] of [
      [Object.create(null) as unknown, '[object Object]'],
      [throwingText, '[object Object]'],
      [throwingMessage, 'unprintable error'],
    ]) {
      const d = decideDelivery(job(), 0, value, policy());
      expect(d.action === 'retry' && d.headers[QueueHeaders.Error]).to.equal(text);
    }
  });

  it('reads x-retry-count as a string or a number', () => {
    expect(retryCountOf({ [QueueHeaders.RetryCount]: '3' })).to.equal(3);
    expect(retryCountOf({ [QueueHeaders.RetryCount]: 3 })).to.equal(3);
    expect(retryCountOf({ [QueueHeaders.RetryCount]: 'x' })).to.equal(0);
    expect(retryCountOf({ [QueueHeaders.RetryCount]: '-2' })).to.equal(0);
    expect(retryCountOf(undefined)).to.equal(0);
  });

  it('names the error in x-error when it has no message', () => {
    const d = decideDelivery(job(), 0, new TypeError(), policy());
    expect(d.action === 'retry' && d.headers[QueueHeaders.Error]).to.equal('TypeError');
  });

  it('tells a non-retryable failure by marker or by name', () => {
    expect(isNonRetryableFailure(new NonRetryableError('no'))).to.equal(true);
    expect(isNonRetryableFailure(new PermanentJobFailure('denied', 'no access'))).to.equal(true);
    expect(isNonRetryableFailure(new Error('boom'))).to.equal(false);
  });

  it('dead-letters a subclass of NonRetryableError that renames itself', () => {
    class CardExpired extends NonRetryableError {
      constructor() {
        super('card expired');
        this.name = 'CardExpired';
      }
    }
    expect(decideDelivery(job(), 0, new CardExpired(), policy())).to.include({ action: 'dead-letter', reason: 'non-retryable' });
  });
  it('writes x-forced-count on a forced retry, one above the received count, and 0 on any other decision of a copy that carried it', () => {
    const forced = queueRedelivery(1000, new Error('claim failed'));
    const carried = event({ Headers: { [QueueHeaders.ForcedCount]: '4' } });
    const retrying = policy({ onEventFailure: 'retry' });
    const countOf = (d: DeliveryDecision) => (d.action === 'ack' ? undefined : d.headers[QueueHeaders.ForcedCount]);
    expect(countOf(decideDelivery(event(), 0, forced, policy()))).to.equal('1');
    expect(countOf(decideDelivery(carried, 0, forced, policy()))).to.equal('5');
    expect(countOf(decideDelivery(carried, 0, new Error('boom'), retrying))).to.equal('0');
    expect(countOf(decideDelivery(carried, 2, new Error('boom'), retrying))).to.equal('0');
    expect(countOf(decideDelivery(carried, 0, new RedeliverLater(10), policy()))).to.equal('0');
    expect(countOf(decideDelivery(event(), 0, new Error('boom'), retrying))).to.equal(undefined);
  });

  it('reads x-forced-count as a whole number, 0 when missing or malformed, and never re-emits it', () => {
    expect(forcedCountOf({ [QueueHeaders.ForcedCount]: '3' })).to.equal(3);
    expect(forcedCountOf({ [QueueHeaders.ForcedCount]: 'x' })).to.equal(0);
    expect(forcedCountOf({ [QueueHeaders.ForcedCount]: '-1' })).to.equal(0);
    expect(forcedCountOf({ [QueueHeaders.ForcedCount]: '1.5' })).to.equal(0);
    expect(forcedCountOf(undefined)).to.equal(0);
    expect(withoutTransportHeaders({ [QueueHeaders.ForcedCount]: '2', [QueueHeaders.TraceParent]: 't' })).to.deep.equal({ [QueueHeaders.TraceParent]: 't' });
  });
});

describe('delivery routing', function () {
  this.timeout(60_000);
  afterEach(reset);

  it('resolves the policy from the route, then from the connection', async () => {
    const client = await clientWith(
      { SendInvoice: { maxRetries: 4, backoff: { kind: 'fixed', delayMs: 700 }, deadLetterChannel: '/queue/invoices.dlq' } },
      { retryDelay: 100, defaultQueueDeadLetterChannel: '/queue/dlq' },
    );
    expect(resolveDeliveryPolicy(client, job())).to.deep.equal({ maxRetries: 4, backoff: { kind: 'fixed', delayMs: 700 }, deadLetterChannel: '/queue/invoices.dlq', onEventFailure: 'drop' });
    expect(resolveDeliveryPolicy(client, event())).to.deep.equal({ maxRetries: 0, backoff: { kind: 'exponential', delayMs: 100 }, deadLetterChannel: '/queue/dlq', onEventFailure: 'drop' });
  });

  it("prefers a job's own RetryCount over the route", async () => {
    const client = await clientWith({ SendInvoice: { maxRetries: 4 } });
    const own: IQueueJob = { ...job(), RetryCount: 1 };
    expect(resolveDeliveryPolicy(client, own)).to.include({ maxRetries: 1 });
  });

  it('accepts valid delivery options on a route', async () => {
    const client = await clientWith({ Shipped: { backoff: { kind: 'exponential', delayMs: 5, maxDelayMs: 50 }, onEventFailure: 'retry', groupBy: 'OrderId', maxRetries: 3 } });
    expect(client.getRouteOption(Shipped, 'groupBy')).to.equal('OrderId');
    expect(client.getMaxRetriesForMessage(Shipped)).to.equal(3);
  });

  it('reads an option from the first entry of this connection that declares it', async () => {
    const client = await clientWith({ Shipped: ['/topic/a', { channel: '/topic/b', connection: 'other', groupBy: 'Foreign' }, { channel: '/topic/c', groupBy: 'OrderId' }] }, { name: 'bh' });
    expect(client.getRouteOption(Shipped, 'groupBy')).to.equal('OrderId');
    expect(client.getRouteOption(Shipped, 'backoff')).to.equal(undefined);
  });

  const BAD_ROUTES = [
    { backoff: { kind: 'linear', delayMs: 5 } },
    { backoff: { kind: 'fixed', delayMs: -1 } },
    { backoff: { kind: 'fixed', delayMs: 5, maxDelayMs: 1.5 } },
    { onEventFailure: 'requeue' },
    { groupBy: '' },
    { groupBy: ' \t' },
    { maxRetries: -1 },
    { maxRetries: 1.5 },
  ];
  for (const bad of BAD_ROUTES) {
    it(`fails the boot on ${JSON.stringify(bad)}`, async () => {
      await expect(configure({ Shipped: bad })).to.be.rejectedWith(InvalidConfiguration);
      await expect(configure({ Shipped: ['/topic/a', { channel: '/topic/b', ...bad }] })).to.be.rejectedWith(InvalidConfiguration);
    });
  }

  it('fails the boot on a bad route of a later connection', async () => {
    await expect(
      configure(
        { Shipped: [{ channel: '/topic/a', connection: 'a' }, { channel: '/topic/b', connection: 'b', onEventFailure: 'requeue' }] },
        { default: 'a', connections: [{ service: 'BlackHoleQueueClient', name: 'a' }, { service: 'BlackHoleQueueClient', name: 'b' }] },
      ),
    ).to.be.rejectedWith(InvalidConfiguration, /onEventFailure|routing/);
  });

  it('passes a valid list of routes', async () => {
    await configure({ Shipped: ['/topic/a', { channel: '/topic/b', backoff: { kind: 'fixed', delayMs: 5 } }], Plain: '/queue/plain' });
  });

  for (const value of [true, false, 5, null]) {
    it(`refuses a groupBy or maxRetries of ${JSON.stringify(value)} instead of coercing it`, async () => {
      await expect(configure({ Shipped: { groupBy: value } })).to.be.rejectedWith(InvalidConfiguration);
      await expect(configure({ Shipped: [{ channel: '/topic/s', groupBy: value }] })).to.be.rejectedWith(InvalidConfiguration);
      if (typeof value !== 'number') await expect(configure({ Shipped: { maxRetries: value } })).to.be.rejectedWith(InvalidConfiguration);
    });
  }

  it('keeps a groupBy that names a field', async () => {
    const configuration = await configure({ Shipped: { groupBy: 'CustomerId' }, Paid: [{ channel: '/topic/p', groupBy: ' x ' }] });
    expect(configuration.get('queue.routing.Shipped')).to.deep.equal({ groupBy: 'CustomerId' });
    expect(configuration.get('queue.routing.Paid')).to.deep.equal([{ channel: '/topic/p', groupBy: ' x ' }]);
  });

  it('defaults the routing to none', async () => {
    connections = { default: 'bh', connections: [] };
    await reset();
    beforeConfigure = DI.snapshot();
    DI.register(NoRoutingConf).as(Configuration);
    expect((await DI.resolve(Configuration)).get('queue.routing')).to.deep.equal({});
  });

  // the Configuration's own validator coerces in place, so these check the stored value, not only the verdict
  it('keeps a delay in milliseconds and a retry count a number', async () => {
    const configuration = await configure({ Shipped: { backoff: { kind: 'exponential', delayMs: 0, maxDelayMs: 5000 } }, Paid: [{ channel: '/topic/p', backoff: { kind: 'fixed', delayMs: '250' }, maxRetries: '2' }] });
    expect(configuration.get('queue.routing.Shipped')).to.deep.equal({ backoff: { kind: 'exponential', delayMs: 0, maxDelayMs: 5000 } });
    expect(configuration.get('queue.routing.Paid')).to.deep.equal([{ channel: '/topic/p', backoff: { kind: 'fixed', delayMs: 250 }, maxRetries: 2 }]);
  });

  for (const delay of [null, true, false, '', ' ', '\t', -1, 1.5, '5s', 'soon']) {
    it(`refuses a delay of ${JSON.stringify(delay)}`, async () => {
      await expect(configure({ Shipped: { backoff: { kind: 'fixed', delayMs: 5, maxDelayMs: delay } } })).to.be.rejectedWith(InvalidConfiguration);
      await expect(configure({ Shipped: [{ channel: '/topic/s', backoff: { kind: 'fixed', delayMs: delay } }] })).to.be.rejectedWith(InvalidConfiguration);
    });
  }
});
