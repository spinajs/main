import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { IQueueMessage, QueueEvent, QueueMessageType, QueueSubscription, QueueSubscriptions } from '../src/index.js';

class OrderPlaced extends QueueEvent {}
class InvoicePaid extends QueueEvent {}

const message: IQueueMessage = { CreatedAt: DateTime.now(), Name: 'OrderPlaced', Type: QueueMessageType.Event, Persistent: false, Priority: 0 };
const noop = async () => undefined;
const keysOf = (entries: QueueSubscription[]) => entries.map((e) => e.key);

describe('QueueSubscriptions', () => {
  let subscriptions: QueueSubscriptions;

  beforeEach(() => {
    subscriptions = new QueueSubscriptions(QueueSubscription, (channel, id) => (channel.startsWith('/topic/') && id ? `${channel}#${id}` : channel));
  });

  describe('add()', () => {
    it('stores one entry per key and lets classes of a channel share it', () => {
      const first = subscriptions.add(OrderPlaced, ['/topic/a', '/queue/b'], noop, { subscriptionId: 'ledger', durable: true });
      const second = subscriptions.add(InvoicePaid, ['/queue/b'], noop);

      expect(keysOf(first)).to.deep.equal(['/topic/a#ledger', '/queue/b']);
      expect(second).to.deep.equal([first[1]]);
      expect(subscriptions.all()).to.deep.equal(first);
      expect(first[0]).to.include({ channel: '/topic/a', subscriptionId: 'ledger', durable: true });
    });

    it('returns nothing for a handler that is registered already', () => {
      subscriptions.add(OrderPlaced, ['/queue/a'], noop);
      expect(subscriptions.add(OrderPlaced, ['/queue/a'], noop)).to.deep.equal([]);
    });

    it('refuses another handler of one target and stores nothing on the other channels', () => {
      subscriptions.add(OrderPlaced, ['/queue/b'], noop);
      expect(() => subscriptions.add(OrderPlaced, ['/queue/a', '/queue/b'], async () => undefined)).to.throw(InvalidArgument, /\/queue\/b already has a handler for OrderPlaced on/);
      expect(keysOf(subscriptions.all())).to.deep.equal(['/queue/b']);
    });
  });

  describe('remove()', () => {
    it('removes a class only, and returns the entry with its last handler', () => {
      const [entry] = subscriptions.add(OrderPlaced, ['/queue/a'], noop);
      subscriptions.add(InvoicePaid, ['/queue/a'], noop);

      expect(subscriptions.remove(OrderPlaced, ['/queue/a'])).to.deep.equal([]);
      expect(subscriptions.remove(InvoicePaid, ['/queue/a'])).to.deep.equal([entry]);
      expect(subscriptions.all()).to.deep.equal([]);
    });

    it('removes every handler and subscription id of a channel given by name', () => {
      const [ledger] = subscriptions.add(OrderPlaced, ['/topic/a'], noop, { subscriptionId: 'ledger' });
      const [receipts] = subscriptions.add(InvoicePaid, ['/topic/a'], noop, { subscriptionId: 'receipts' });

      expect(subscriptions.remove('/topic/a', ['/topic/a'])).to.deep.equal([ledger, receipts]);
      expect(ledger.handlers.size).to.equal(0);
      expect(subscriptions.all()).to.deep.equal([]);
    });
  });

  describe('drop()', () => {
    it('undoes one add() and leaves the other subscription ids of the channel', () => {
      subscriptions.add(OrderPlaced, ['/topic/a'], noop, { subscriptionId: 'ledger' });
      const added = subscriptions.add(OrderPlaced, ['/topic/a'], noop, { subscriptionId: 'receipts' });

      expect(subscriptions.drop(OrderPlaced, added)).to.deep.equal(added);
      expect(keysOf(subscriptions.all())).to.deep.equal(['/topic/a#ledger']);
    });

    it('leaves a newer subscription of the same key', () => {
      const old = subscriptions.add(OrderPlaced, ['/queue/a'], noop);
      subscriptions.remove(OrderPlaced, ['/queue/a']);
      const [newer] = subscriptions.add(OrderPlaced, ['/queue/a'], noop);

      subscriptions.drop(OrderPlaced, old);
      expect(subscriptions.all()).to.deep.equal([newer]);
    });
  });

  it('clear() forgets every entry and returns them', () => {
    const added = subscriptions.add(OrderPlaced, ['/queue/a', '/queue/b'], noop);
    expect(subscriptions.clear()).to.deep.equal(added);
    expect(subscriptions.all()).to.deep.equal([]);
  });

  describe('run()', () => {
    it('runs the handlers in turn and stops at the first failure', async () => {
      const calls: string[] = [];
      const [entry] = subscriptions.add(OrderPlaced, ['/queue/a'], async () => {
        await new Promise((resolve) => setImmediate(resolve));
        calls.push('order');
      });
      subscriptions.add(InvoicePaid, ['/queue/a'], async () => {
        calls.push('invoice');
        throw new Error('declined');
      });
      subscriptions.add('/queue/a', ['/queue/a'], async () => void calls.push('raw'));

      const error = await entry.run(message).catch((e: unknown) => e);
      expect(error).to.have.property('message', 'declined');
      expect(calls).to.deep.equal(['order', 'invoice']);
    });

    it('rejects without a handler, so the message is never taken for handled', async () => {
      const [entry] = subscriptions.add(OrderPlaced, ['/queue/a'], noop);
      subscriptions.remove(OrderPlaced, ['/queue/a']);

      const error = await entry.run(message).catch((e: unknown) => e);
      expect(error).to.be.instanceOf(InvalidOperation);
    });
  });
});
