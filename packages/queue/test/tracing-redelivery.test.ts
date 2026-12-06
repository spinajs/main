import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { SpanStatusCode } from '@opentelemetry/api';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';

import { isRedeliverLater, QueueMessageType, RedeliverLater, withConsumerSpan } from '../src/index.js';
import type { IQueueMessage } from '../src/index.js';

class HandlerFailed extends Error {}

// A RedeliverLater thrown by another copy of @spinajs/queue: only the Symbol.for mark is shared, not the class.
class ForeignRedeliverLater extends Error {
  constructor() {
    super('redeliver in 10 ms');
    Object.defineProperty(this, Symbol.for('spinajs:queue:redeliver-later'), { value: true });
  }
}

const MESSAGE: IQueueMessage = { Name: 'TracedPing', Type: QueueMessageType.Event, CreatedAt: DateTime.now(), Persistent: false, Priority: 0 };

const rejection = (error: Error, message: IQueueMessage = MESSAGE): Promise<unknown> =>
  withConsumerSpan(message, () => Promise.reject(error)).then(
    () => undefined,
    (e: unknown) => e,
  );

describe('queue process span and redelivery signals', () => {
  let spans: InMemorySpans;

  beforeEach(() => {
    spans = useInMemorySpans();
  });

  afterEach(() => spans.detach());

  after(() => resetTracing());

  it('leaves the span unset and marks it when the handler asks for a redelivery', async () => {
    const thrown = await rejection(new RedeliverLater(5_000));

    const [process] = spans.byName('process TracedPing');
    expect(isRedeliverLater(thrown)).to.equal(true);
    expect(process.status.code).to.equal(SpanStatusCode.UNSET);
    expect(process.attributes).to.include({ 'spina.queue.redelivery': true });
    expect(process.attributes).to.not.have.property('error.type');
    expect(process.events).to.deep.equal([]);
  });

  it('marks a look-alike without the queue mark ERROR', async () => {
    await rejection(Object.assign(new Error('redeliver in 10 ms'), { name: 'RedeliverLater', delayMs: 10 }));

    const [process] = spans.byName('process TracedPing');
    expect(process.status.code).to.equal(SpanStatusCode.ERROR);
    expect(process.attributes).to.not.have.property('spina.queue.redelivery');
  });

  it('still marks any other failure ERROR by its class', async () => {
    await rejection(new HandlerFailed('handler failed'));

    const [process] = spans.byName('process TracedPing');
    expect(process.status).to.deep.equal({ code: SpanStatusCode.ERROR, message: 'HandlerFailed' });
    expect(process.attributes).to.not.have.property('spina.queue.redelivery');
  });

  it('treats a redelivery of a scheduled message, the root of its own trace, the same way', async () => {
    const thrown = await rejection(new RedeliverLater(5_000), { ...MESSAGE, ScheduleDelay: 5_000 });

    const [process] = spans.byName('process TracedPing');
    expect(thrown).to.be.instanceOf(RedeliverLater);
    expect(process.parentSpanContext).to.equal(undefined);
    expect(process.status.code).to.equal(SpanStatusCode.UNSET);
    expect(process.attributes).to.include({ 'spina.queue.redelivery': true });
  });

  it('recognises the signal of another copy of the queue package by its mark', async () => {
    const signal = new ForeignRedeliverLater();
    expect(await rejection(signal)).to.equal(signal);

    const [process] = spans.byName('process TracedPing');
    expect(process.status.code).to.equal(SpanStatusCode.UNSET);
    expect(process.attributes).to.include({ 'spina.queue.redelivery': true });
  });
});
