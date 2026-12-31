import type { Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { IQueueMessage, QueueMessage } from './interfaces.js';

/** What `QueueClient.subscribe()` takes: a channel name, or a message class with all channels it is routed to. */
export type QueueSubscriptionTarget = string | Constructor<QueueMessage>;

export type QueueHandler = (message: IQueueMessage) => Promise<void>;

/**
 * One consumer on the broker and the handlers that share it. A second consumer on the same queue would split its
 * messages between the handlers. A transport extends it with what it runs for the subscription, eg. a consumer tag.
 */
export class QueueSubscription {
  /** By subscribe target. Empty once nobody handles the subscription any more: it is no longer stored then. */
  public readonly handlers = new Map<QueueSubscriptionTarget, QueueHandler>();

  constructor(
    public readonly key: string,
    public readonly channel: string,
    public readonly subscriptionId: string | undefined,
    public readonly durable: boolean,
  ) {}

  /**
   * Runs the handlers in turn: the first failure settles the message, which must not happen while another one works on it.
   *
   * @throws InvalidOperation without a handler. The message was not handled, so never ack it; a broker that delivers
   * after the unsubscribe needs a check before this call, because the failure path drops an event.
   */
  public async run(message: IQueueMessage): Promise<void> {
    if (this.handlers.size === 0) throw new InvalidOperation(`The subscription on ${this.channel} has no handler`);
    for (const handler of [...this.handlers.values()]) await handler(message);
  }
}

/**
 * The subscriptions of one queue connection. It only keeps them: the transport starts the consumer of an entry it has
 * not started yet, and stops the entries `remove()` and `drop()` return.
 */
export class QueueSubscriptions<T extends QueueSubscription = QueueSubscription> {
  private readonly entries = new Map<string, T>();

  /** @param keyOf - subscriptions with one key share one consumer */
  constructor(
    private readonly Entry: new (key: string, channel: string, subscriptionId: string | undefined, durable: boolean) => T,
    private readonly keyOf: (channel: string, subscriptionId?: string) => string,
  ) {}

  /**
   * Adds the handler to the subscription of every channel, new or existing. Synchronous, so nothing comes between the
   * check and the registration.
   *
   * @returns the entries that got the handler: none for a handler that is registered already
   * @throws InvalidArgument when the target has another handler on one of the channels; nothing is stored then
   */
  public add(target: QueueSubscriptionTarget, channels: string[], handler: QueueHandler, options: { subscriptionId?: string; durable?: boolean } = {}): T[] {
    const { subscriptionId, durable = false } = options;

    for (const channel of channels) {
      const registered = this.entries.get(this.keyOf(channel, subscriptionId))?.handlers.get(target);
      if (registered && registered !== handler) {
        throw new InvalidArgument(
          `${channel} already has a handler for ${typeof target === 'string' ? target : target.name} on this connection, and a queue channel has one subscription: its consumers share the messages, they do not each get a copy. ` +
            `Call both from one handler, or use a topic with one subscriptionId per handler if the transport has topics`,
        );
      }
    }

    const added: T[] = [];
    for (const channel of channels) {
      const key = this.keyOf(channel, subscriptionId);
      let entry = this.entries.get(key);
      if (!entry) this.entries.set(key, (entry = new this.Entry(key, channel, subscriptionId, durable)));
      if (entry.handlers.has(target)) continue;
      entry.handlers.set(target, handler);
      added.push(entry);
    }
    return added;
  }

  /**
   * Removes a message class from its channels, or everything on a channel given by name.
   *
   * @returns the entries nobody handles any more
   */
  public remove(target: QueueSubscriptionTarget, channels: string[]): T[] {
    const entries = this.all().filter((e) => channels.includes(e.channel));
    if (typeof target === 'string') entries.forEach((e) => e.handlers.clear());
    return this.drop(target, entries);
  }

  /**
   * Undoes an `add()` whose consumers could not be started.
   *
   * @returns the entries nobody handles any more
   */
  public drop(target: QueueSubscriptionTarget, entries: T[]): T[] {
    entries.forEach((e) => e.handlers.delete(target));
    const unhandled = entries.filter((e) => e.handlers.size === 0);
    for (const e of unhandled) {
      // the key can belong to a newer subscription by now
      if (this.entries.get(e.key) === e) this.entries.delete(e.key);
    }
    return unhandled;
  }

  public all(): T[] {
    return [...this.entries.values()];
  }

  /** Forgets every subscription and returns them. */
  public clear(): T[] {
    const entries = this.all();
    this.entries.clear();
    return entries;
  }
}
