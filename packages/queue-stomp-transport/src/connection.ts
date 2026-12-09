import { UnexpectedServerError, InvalidArgument } from '@spinajs/exceptions';
import { IQueueMessage, IQueueJob, QueueClient, QueueHeaders, QueueJob, QueueMessage, QueueMessageType, UnparseableMessageError, decideDelivery, isCrash, isJob, readQueueHeaders, resolveDeliveryPolicy, retryCountOf, unparseableMessage, withoutTransportHeaders, type DeliveryDecision } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import _ from 'lodash';
import { Constructor, Injectable, PerInstanceCheck } from '@spinajs/di';
import { BackoffType, ResiliencePipeline, ResiliencePipelineBuilder } from '@spinajs/util';
import { randomUUID } from 'crypto';
import { DateTime } from 'luxon';

import { StompConnection } from './stomp-connection.js';

/**
 * Default time to wait for a broker RECEIPT frame when publishing a message
 * before the emit is considered failed. Can be overridden via `Options.receiptTimeout`.
 */
const DEFAULT_RECEIPT_TIMEOUT_MS = 5000;

const DEFAULT_PREFETCH = 1;
const TOPIC_PREFIX = '/topic/';
const VIRTUAL_TOPIC_PREFIX = '/topic/VirtualTopic.';

/** SEND frame headers stompjs or the broker own; stompjs spreads the frame headers over `destination`. */
const FRAME_HEADERS = new Set(['destination', 'receipt', 'transaction', 'content-length', 'content-type', 'message-id', 'subscription', 'ack']);

/**
 * Describes a subscription we want to keep alive across reconnects.
 *
 * stompjs does NOT replay subscriptions after a socket drop, so we track the
 * intent ( channel + callback + options ) and re-create the live subscription
 * inside `onConnect` on every ( re )connect.
 */
interface ISubscriptionDescriptor {
  channel: string;

  // runs every handler in `handlers`: one broker subscription per subscription key serves all of them,
  // because on a queue a second subscription would split the messages between the two
  callback: (e: IQueueMessage) => Promise<void>;

  // keyed by what was passed to subscribe(): the channel string or the message class
  handlers: Map<string | Constructor<QueueMessage>, (e: IQueueMessage) => Promise<void>>;
  subscriptionId?: string;
  durable?: boolean;
  // under virtual topics: the queue a named topic subscription consumes instead of the topic
  queue?: string;

  // current live subscription handle, valid only while connected
  active?: Stomp.StompSubscription;
}

/**
 * A message emitted while the client was disconnected. It is buffered and
 * flushed once the connection is ( re )established.
 */
interface IPendingEmit {
  message: IQueueMessage;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const DEFAULT_EMIT_RECONNECT_TIMEOUT_MS = 60000;

@PerInstanceCheck()
@Injectable(QueueClient)
export class StompQueueClient extends StompConnection {
  protected Subscriptions = new Map<string, ISubscriptionDescriptor>();

  protected PendingEmits: IPendingEmit[] = [];

  protected PrefetchSize = DEFAULT_PREFETCH;
  protected VirtualTopics = false;

  /** Publisher-side resilience: retry each receipt-confirmed publish with backoff so a transient
   * broker hiccup / receipt timeout doesn't fail the emit. Duplicates are handled by consumer dedup. */
  protected EmitPipeline: ResiliencePipeline<void> = this.buildEmitPipeline();

  protected get ReceiptTimeout(): number {
    return this.Options.receiptTimeout ?? this.TransportOptions?.receiptTimeout ?? DEFAULT_RECEIPT_TIMEOUT_MS;
  }

  protected get EmitReconnectTimeout(): number {
    return this.TransportOptions?.emitReconnectTimeout ?? DEFAULT_EMIT_RECONNECT_TIMEOUT_MS;
  }

  /** Reads `options.prefetch`; same key as queue-amqp-transport. */
  protected readPrefetch(): number {
    const raw = this.TransportOptions?.prefetch;
    if (raw === undefined) {
      return DEFAULT_PREFETCH;
    }

    const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new InvalidArgument(`Queue connection ${this.Options.name}: options.prefetch must be a positive integer, got ${JSON.stringify(raw)}`);
    }

    return value;
  }

  protected readVirtualTopics(): boolean {
    const raw = this.TransportOptions?.virtualTopics;
    if (raw === undefined) {
      return false;
    }

    if (typeof raw !== 'boolean') {
      throw new InvalidArgument(`Queue connection ${this.Options.name}: options.virtualTopics must be a boolean, got ${JSON.stringify(raw)}`);
    }

    return raw;
  }

  protected readTransportOptions(): void {
    this.PrefetchSize = this.readPrefetch();
    this.VirtualTopics = this.readVirtualTopics();
  }

  protected onConnected(): void {
    for (const desc of this.Subscriptions.values()) {
      this.applySubscription(desc);
    }

    this.flushPendingEmits();
  }

  protected onDisposing(): void {
    // fail any still-buffered emits so callers awaiting them don't hang forever
    const pending = this.PendingEmits;
    this.PendingEmits = [];
    for (const p of pending) {
      p.reject(new UnexpectedServerError(`Queue connection ${this.Options.name} disposed before message could be sent`));
    }

    // the live subscriptions end with the socket; deactivate() sends no UNSUBSCRIBE, so durable ones stay on the broker
    this.Subscriptions.clear();
  }

  public async emit(message: IQueueMessage): Promise<void> {
    if (!this.Client?.connected) {
      if (this.Disposing) {
        throw new UnexpectedServerError(`Cannot emit message, queue connection ${this.Options.name} is disposing`);
      }

      // not connected - buffer and flush on next ( re )connect
      return new Promise<void>((resolve, reject) => {
        this.PendingEmits.push({ message, resolve, reject });
        this.Log.warn({ connection: this.Options.name, messageName: message.Name, pending: this.PendingEmits.length }, 'Queue ${connection} not connected, message ${messageName} buffered ( ${pending} pending )');
      });
    }

    return this.publishMessage(message);
  }

  public unsubscribe(channelOrMessage: string | Constructor<QueueMessage>, removeDurable = false) {
    const channels = _.isString(channelOrMessage) ? [channelOrMessage] : this.getChannelForMessage(channelOrMessage);

    for (const [key, desc] of [...this.Subscriptions]) {
      if (!channels.includes(desc.channel)) {
        continue;
      }

      // a string drops the whole channel, a message class only its own handler
      if (_.isString(channelOrMessage)) {
        desc.handlers.clear();
      } else {
        desc.handlers.delete(channelOrMessage);
      }

      if (desc.handlers.size > 0) {
        continue;
      }

      this.endSubscription(desc, removeDurable);
      this.Subscriptions.delete(key);
    }
  }

  /** Ends the live subscription of a descriptor nobody handles any more. */
  protected endSubscription(desc: ISubscriptionDescriptor, removeDurable: boolean) {
    const frameId = this.frameIdOf(desc);

    if (desc.queue && removeDurable) {
      this.Log.warn({ queue: desc.queue, channel: desc.channel }, 'Stopped consuming ${queue}; the consumer queue of ${channel} stays on the broker and keeps collecting messages until it is deleted there');
    }

    if (!this.Connected) {
      // the live subscription went away with the socket; UNSUBSCRIBE cannot be sent without one
      if (!desc.queue && desc.durable && removeDurable) {
        this.Log.warn({ subscriptionId: desc.subscriptionId, channel: desc.channel }, 'Not connected, broker-side durable subscription ${subscriptionId} on channel ${channel} was not removed');
      }
    } else if (!desc.queue && desc.durable && removeDurable && desc.subscriptionId && frameId) {
      // delete the broker-side durable subscription, not just stop consuming.
      // ActiveMQ removes a durable sub when UNSUBSCRIBE carries its subscription name.
      this.Client.unsubscribe(frameId, { 'activemq.subscriptionName': desc.subscriptionId });
      this.Log.info({ subscriptionId: desc.subscriptionId, channel: desc.channel }, 'Removed durable subscription ${subscriptionId} on channel ${channel}');
    } else {
      desc.active?.unsubscribe();
    }
  }

  /** Topic subscriptions with different subscription ids are separate broker subscriptions; everything else shares the channel's. */
  protected subscriptionKey(channel: string, subscriptionId?: string): string {
    return channel.startsWith(TOPIC_PREFIX) && subscriptionId ? `${channel}#${subscriptionId}` : channel;
  }

  /** stompjs routes a MESSAGE frame by the SUBSCRIBE id, so two subscriptions of one connection never share one. */
  protected frameIdOf(desc: ISubscriptionDescriptor): string | undefined {
    return desc.subscriptionId ? `${desc.subscriptionId}@${desc.channel}` : undefined;
  }

  /** ActiveMQ's virtual-topic convention: a named subscriber of VirtualTopic.X consumes the queue Consumer.<id>.VirtualTopic.X. */
  protected consumerQueueOf(channel: string, subscriptionId?: string): string | undefined {
    if (!this.VirtualTopics || !subscriptionId || !channel.startsWith(VIRTUAL_TOPIC_PREFIX)) {
      return undefined;
    }

    return `/queue/Consumer.${subscriptionId}.VirtualTopic.${channel.slice(VIRTUAL_TOPIC_PREFIX.length)}`;
  }

  /** Refuses, when the subscription is made, what the failure path could not execute later. */
  protected assertSubscribable(channelOrMessage: string | Constructor<QueueMessage>, channels: string[], subscriptionId?: string): void {
    const topics = channels.filter((c) => c.startsWith(TOPIC_PREFIX));

    if (this.VirtualTopics && subscriptionId && topics.length > 0) {
      // ActiveMQ splits a destination on ',' into a composite destination
      if (/[.*>,]/.test(subscriptionId)) {
        throw new InvalidArgument(`subscriptionId ${subscriptionId} names an ActiveMQ consumer queue under options.virtualTopics, so it cannot contain '.', '*', '>' or ','`);
      }

      const plain = topics.filter((c) => !c.startsWith(VIRTUAL_TOPIC_PREFIX));
      if (plain.length > 0) {
        throw new InvalidArgument(`With options.virtualTopics a named topic subscription consumes a queue, which only a /topic/VirtualTopic.* channel has; ${plain.join(', ')} is not one ( connection ${this.Options.name} )`);
      }
    }

    // a job is retried through its own queue, never through a topic subscription's consumer queue
    if (!_.isString(channelOrMessage) && !(channelOrMessage.prototype instanceof QueueJob) && this.getRouteOption(channelOrMessage, 'onEventFailure') === 'retry') {
      const stranded = topics.filter((c) => !this.consumerQueueOf(c, subscriptionId));
      if (stranded.length > 0) {
        throw new InvalidArgument(
          `queue.routing.${channelOrMessage.name}.onEventFailure is 'retry', but ${stranded.join(', ')} on connection ${this.Options.name} has no consumer queue to retry into: set options.virtualTopics, give the subscription a subscriptionId and route the event to a /topic/VirtualTopic.* channel, or route it to a /queue/ channel`,
        );
      }
    }
  }

  public async subscribe(channelOrMessage: string | Constructor<QueueMessage>, callback: (e: IQueueMessage) => Promise<void>, subscriptionId?: string, durable?: boolean): Promise<void> {
    const channels = _.isString(channelOrMessage) ? [channelOrMessage] : this.getChannelForMessage(channelOrMessage);
    this.assertSubscribable(channelOrMessage, channels, subscriptionId);

    channels.forEach((c) => {
      const key = this.subscriptionKey(c, subscriptionId);
      const existing = this.Subscriptions.get(key);

      const registered = existing?.handlers.get(channelOrMessage);
      if (registered === callback) {
        return;
      }
      if (registered) {
        throw new InvalidArgument(
          `${c} already has a handler on this connection, and a queue channel has one subscription: its consumers share the messages, they do not each get a copy. ` +
            `Use a topic with one subscriptionId per handler, or call both from one handler`,
        );
      }

      if (durable && !subscriptionId) {
        throw new InvalidArgument(`subscriptionId cannot be empty if using durable subscriptions`);
      }

      if (existing) {
        existing.handlers.set(channelOrMessage, callback);
        this.Log.info({ channel: c }, 'Channel ${channel} already subscribed, handler added to the existing subscription');
        return;
      }

      const handlers: ISubscriptionDescriptor['handlers'] = new Map([[channelOrMessage, callback]]);
      const desc: ISubscriptionDescriptor = {
        channel: c,
        callback: (e) => Promise.all([...handlers.values()].map((h) => h(e))).then(() => undefined),
        handlers,
        subscriptionId,
        durable,
        queue: this.consumerQueueOf(c, subscriptionId),
      };
      this.Subscriptions.set(key, desc);

      // if already connected subscribe now, otherwise it will be applied on next onConnect
      if (this.Client?.connected) {
        this.applySubscription(desc);
      } else {
        this.Log.info({ channel: c }, 'Channel ${channel} recorded, will subscribe once connected');
      }
    });
  }

  /**
   * Creates the live broker subscription for a tracked descriptor.
   * Called on initial subscribe and replayed for every descriptor on reconnect.
   */
  protected applySubscription(desc: ISubscriptionDescriptor) {
    const headers: Stomp.StompHeaders = { ack: 'client-individual', 'activemq.prefetchSize': `${this.PrefetchSize}` };

    const frameId = this.frameIdOf(desc);
    if (frameId) {
      headers.id = frameId;
    }

    // a consumer queue is durable by nature and takes no subscription name
    if (desc.durable && !desc.queue) {
      // durable subscriptions require a stable name ( guarded in subscribe() )
      headers['activemq.subscriptionName'] = desc.subscriptionId!;
    }

    desc.active = this.Client.subscribe(
      desc.queue ?? desc.channel,
      (message) => {
        let qMessage: IQueueMessage;

        try {
          qMessage = JSON.parse(message.body);
        } catch (err) {
          this.Log.error({ error: err, channel: desc.channel }, 'Cannot parse message body on channel ${channel}');
          this.handleUnparseableMessage(message, desc, err);
          return;
        }

        // luxon DateTime serializes to an ISO string over the wire - rehydrate it
        if (typeof (qMessage.CreatedAt as unknown) === 'string') {
          qMessage.CreatedAt = DateTime.fromISO(qMessage.CreatedAt as unknown as string);
        }

        this.fromFrame(qMessage, message);

        // two-argument then: a failed settle must not be treated as a failed handler
        // eslint-disable-next-line promise/catch-or-return -- both handlers settle the message and log their own errors, there is nothing left to catch
        desc.callback(qMessage).then(
          () => this.settle(message, 'ack'),
          (err) => this.handleFailedMessage(message, qMessage, desc, err),
        );
      },
      headers,
    );

    this.Log.success({ channel: desc.channel, durable: !!desc.durable }, 'Channel ${channel}, durable: ${durable} subscribed and ready to receive messages !');
  }

  /**
   * STOMP's own `message-id` is the broker's id, so the MessageId travels in `x-spinajs-message-id`. The body wins for
   * MessageId; the frame's standard headers win over the body's, since retries and dead letters rewrite them.
   */
  protected fromFrame(qMessage: IQueueMessage, message: Stomp.IMessage): void {
    const messageId = qMessage.MessageId ?? message.headers?.[QueueHeaders.MessageId];
    const standard = readQueueHeaders(message.headers);
    if (messageId !== undefined) qMessage.MessageId = messageId;
    if (qMessage.Headers || Object.keys(standard).length > 0) qMessage.Headers = { ...qMessage.Headers, ...standard };
  }

  /** A crash stands for a dead consumer: nothing is settled, and the broker redelivers when the connection drops. */
  protected handleFailedMessage(message: Stomp.IMessage, qMessage: IQueueMessage, desc: ISubscriptionDescriptor, err: unknown) {
    if (isCrash(err)) {
      this.Log.error({ error: err, channel: desc.channel, messageName: qMessage.Name }, 'The consumer of ${messageName} on ${channel} crashed; the frame stays unsettled until the connection drops');
      return;
    }

    const decision = decideDelivery(qMessage, retryCountOf(message.headers), err, resolveDeliveryPolicy(this, qMessage));
    this.executeDecision(message, qMessage, desc, decision);
  }

  protected executeDecision(message: Stomp.IMessage, qMessage: IQueueMessage, desc: ISubscriptionDescriptor, decision: DeliveryDecision) {
    if (decision.action === 'ack') {
      if (decision.dropped) {
        this.Log.warn({ channel: desc.channel, messageName: qMessage.Name, reason: decision.reason }, 'Event handler failed on channel ${channel}, dropping message ${messageName}. ${reason}');
      }
      this.settle(message, 'ack');
      return;
    }

    if (decision.action === 'dead-letter') {
      this.deadLetter(message, decision.channel, { ...decision.headers, [QueueHeaders.OriginalDestination]: desc.channel });
      return;
    }

    // a republish to a topic reaches every subscriber, so without a consumer queue a topic takes back a job only
    const target = desc.queue ?? (!desc.channel.startsWith(TOPIC_PREFIX) || qMessage.Type === QueueMessageType.Job ? desc.channel : undefined);
    if (!target) {
      if (decision.forced) {
        // never acked; a NACK does not redeliver on ActiveMQ, the frame goes to the broker's dead-letter queue
        this.Log.error({ channel: desc.channel, messageName: qMessage.Name }, '${messageName} on ${channel} asked for a later delivery, but this topic subscription has no consumer queue to redeliver into; nacking it');
        this.settle(message, 'nack');
        return;
      }

      this.Log.error({ channel: desc.channel, messageName: qMessage.Name }, 'Event ${messageName} on ${channel} cannot be retried without options.virtualTopics and a subscriptionId; dropping it');
      this.settle(message, 'ack');
      return;
    }

    // AMQ_SCHEDULED_* of the original are not copied: the delay below replaces them, and a cron must not run again on a retry
    const headers: Stomp.StompHeaders = { persistent: 'true', 'content-type': 'application/json', ...decision.headers };
    if (qMessage.Priority) {
      headers.priority = `${qMessage.Priority}`;
    }
    if (isJob(qMessage) && qMessage.JobId) {
      headers['correlation-id'] = qMessage.JobId;
    }
    if (decision.delayMs > 0) {
      headers.AMQ_SCHEDULED_DELAY = `${decision.delayMs}`;
    }

    // ack the original only once the broker confirmed the rescheduled copy
    this.sendWithReceipt(target, message.body, headers)
      .then(() => {
        this.settle(message, 'ack');
        this.Log.warn({ messageName: qMessage.Name, channel: target, attempt: decision.attempt, delay: decision.delayMs, reason: decision.headers[QueueHeaders.Error] }, '${messageName} failed on ${channel}, retry ${attempt} scheduled in ${delay}ms. ${reason}');
      })
      .catch((retryErr) => {
        this.Log.error({ error: retryErr, messageName: qMessage.Name, channel: target }, 'Failed to reschedule ${messageName} on ${channel}, nacking instead');
        this.settle(message, 'nack');
      });
  }

  /** A body that is not JSON has no type and no route: it goes to the connection's dead-letter channel. */
  protected handleUnparseableMessage(message: Stomp.IMessage, desc: ISubscriptionDescriptor, err: unknown) {
    const stand = unparseableMessage();
    const frameId = message.headers?.[QueueHeaders.MessageId];
    const decision = decideDelivery(frameId ? { ...stand, MessageId: frameId } : stand, 0, new UnparseableMessageError(err), resolveDeliveryPolicy(this, stand));
    this.executeDecision(message, stand, desc, decision);
  }

  /**
   * Publishes the message to the dead-letter channel and acks the original once the broker confirmed. Without a
   * dead-letter channel the message is dropped ( acked ) with a warning: a poison message is never nack-looped.
   */
  protected deadLetter(message: Stomp.IMessage, dlq: string | undefined, headers: Record<string, string>) {
    const channel = headers[QueueHeaders.OriginalDestination];
    const reason = headers[QueueHeaders.Error];

    if (!dlq) {
      this.Log.warn({ channel, reason }, 'Message failed on channel ${channel} and no dead-letter channel is configured - dropping. ${reason}');
      this.settle(message, 'ack');
      return;
    }

    this.sendWithReceipt(dlq, message.body, { persistent: 'true', 'content-type': 'application/json', ...headers })
      .then(() => {
        this.settle(message, 'ack');
        this.Log.warn({ channel, deadLetterChannel: dlq, reason }, 'Message failed on channel ${channel}, routed to dead-letter ${deadLetterChannel}. ${reason}');
      })
      .catch((dlqErr) => {
        this.Log.error({ error: dlqErr, deadLetterChannel: dlq }, 'Failed to route message to dead-letter ${deadLetterChannel}, nacking instead');
        this.settle(message, 'nack');
      });
  }

  /** Only a consumer queue can take a later delivery; a NACK goes to the broker's dead-letter queue. */
  public get RedeliversFailedEvents(): boolean {
    return this.VirtualTopics;
  }

  /**
   * stompjs throws from ack() / nack() once the socket is gone. The broker redelivers an unsettled
   * message after the reconnect anyway, so a failed settle is logged instead of escaping as an
   * unhandled rejection.
   */
  protected settle(message: Stomp.IMessage, how: 'ack' | 'nack') {
    try {
      if (how === 'ack') {
        message.ack();
      } else {
        message.nack();
      }
    } catch (err) {
      this.Log.warn(
        { error: err, how, destination: message.headers?.destination ?? '<unknown>', connection: this.Options.name },
        'Cannot ${how} message on ${destination} ( ${connection} ), the broker will redeliver it',
      );
    }
  }

  /**
   * Publisher-side resilience pipeline used by emit(). Retries a failed / timed-out receipt
   * publish with exponential backoff ( the per-attempt timeout lives in publishWithReceipt ).
   */
  protected buildEmitPipeline(): ResiliencePipeline<void> {
    const attempts = this.TransportOptions?.emitRetries ?? 3;
    const base = this.Options.retryDelay && this.Options.retryDelay > 0 ? this.Options.retryDelay : 200;

    return new ResiliencePipelineBuilder<void>().addRetry({ MaxRetryAttempts: attempts, Delay: base, MaxDelay: 30000, BackoffType: BackoffType.Exponential, UseJitter: true }).build();
  }

  /**
   * Publishes a message to all of its routed channels and resolves only once the
   * broker has acknowledged each publish with a RECEIPT frame.
   */
  protected publishMessage(message: IQueueMessage): Promise<void> {
    const channels = this.getChannelForMessage(message);
    // application headers first, so every header set below wins over them
    const headers: Stomp.StompHeaders = { ..._.omitBy(withoutTransportHeaders(message.Headers), (_value, name) => FRAME_HEADERS.has(name.toLowerCase())), 'content-type': 'application/json' };

    if (message.MessageId) {
      headers[QueueHeaders.MessageId] = message.MessageId;
    }

    // tie jobs to their JobModel row for broker-side traceability
    if ((message as IQueueJob).JobId) {
      headers['correlation-id'] = (message as IQueueJob).JobId!;
    }

    if (message.Persistent) {
      headers['persistent'] = 'true';
    }

    if (message.Priority) {
      headers.priority = `${message.Priority}`;
    }

    if (message.ScheduleCron) {
      headers['AMQ_SCHEDULED_CRON'] = message.ScheduleCron;
    }

    if (message.ScheduleDelay) {
      headers['AMQ_SCHEDULED_DELAY'] = message.ScheduleDelay.toString();
    }

    if (message.SchedulePeriod) {
      headers['AMQ_SCHEDULED_PERIOD'] = message.SchedulePeriod.toString();
    }

    if (message.ScheduleRepeat) {
      headers['AMQ_SCHEDULED_REPEAT'] = message.ScheduleRepeat.toString();
    }

    const body = JSON.stringify(message);

    return Promise.all(channels.map((c) => this.EmitPipeline.execute(() => this.publishWhenConnected(c, body, headers, message)))).then(() => undefined);
  }

  /**
   * A retry that runs after the socket dropped would otherwise hit stompjs' torn-down handler and fail the
   * emit in milliseconds, long before the broker is back.
   */
  protected publishWhenConnected(channel: string, body: string, headers: Stomp.StompHeaders, message: IQueueMessage): Promise<void> {
    if (this.Disposing) {
      return Promise.reject(new UnexpectedServerError(`Queue connection ${this.Options.name} is disposing`));
    }

    if (this.Client?.connected) {
      return this.publishWithReceipt(channel, body, headers, message);
    }

    return this.whenReady(this.EmitReconnectTimeout).then(() => this.publishWithReceipt(channel, body, headers, message));
  }

  /**
   * Publishes to a single channel and waits for the broker RECEIPT frame so the
   * caller gets real delivery confirmation ( bounded by `ReceiptTimeout` ).
   */
  protected publishWithReceipt(channel: string, body: string, headers: Stomp.StompHeaders, message: IQueueMessage): Promise<void> {
    return this.sendWithReceipt(channel, body, headers).then(() => {
      this.Log.trace({ messageType: message.Type, messageName: message.Name, channel, connection: this.Options.name }, 'Published ${messageType} Name: ${messageName} to channel ${channel} ( ${connection} )');
    });
  }

  /**
   * Sends one frame and resolves on its broker RECEIPT, or rejects after `ReceiptTimeout`
   * or when the publish throws.
   */
  protected sendWithReceipt(channel: string, body: string, headers: Stomp.StompHeaders): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const receiptId = randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;

      this.Client.watchForReceipt(receiptId, () => {
        clearTimeout(timer);
        resolve();
      });

      timer = setTimeout(() => {
        // stompjs has no public API to drop a receipt watcher; without this it lives as long as the socket
        delete (this.Client as unknown as { _stompHandler?: { _receiptWatchers?: Record<string, unknown> } })._stompHandler?._receiptWatchers?.[receiptId];
        reject(new UnexpectedServerError(`Timeout waiting for broker receipt while publishing to ${channel} ( ${this.Options.name} )`));
      }, this.ReceiptTimeout);

      try {
        this.Client.publish({
          destination: channel,
          body,
          headers: { ...headers, receipt: receiptId },
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  /**
   * Flushes messages buffered while disconnected. Called from `onConnect`.
   */
  protected flushPendingEmits() {
    if (this.PendingEmits.length === 0) {
      return;
    }

    const pending = this.PendingEmits;
    this.PendingEmits = [];

    this.Log.info({ count: pending.length, connection: this.Options.name }, 'Flushing ${count} buffered message(s) for queue ${connection}');

    for (const p of pending) {
      this.publishMessage(p.message).then(p.resolve).catch(p.reject);
    }
  }
}
