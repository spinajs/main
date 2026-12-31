# Transports

A transport is a `QueueClient`: the class that moves messages to and from one broker connection. `QueueService` builds one client per `queue.connections` entry and calls `emit()`, `subscribe()` and `unsubscribe()` on it. Write your own to support another broker, or extend a shipped one to change channel naming or delivery.

## How it works

1. A transport module registers its class with `@Injectable(QueueClient)` when it is imported.
2. When `QueueService` is resolved, `@AutoinjectService('queue.connections', QueueClient)` finds the class named by each entry's `service` and resolves it with the entry as `Options`. A factory registered under that class builds the instance instead of DI. See [Connections and routing](02-connections-and-routing.md#how-it-works).
3. `QueueClient` extends `AsyncService`, so DI awaits its `resolve()`: connect to the broker there.
4. `QueueService.emit()` calls `client.emit(message)`. The client picks channels with `getChannelForMessage(message)` and publishes.
5. `QueueService.consume()` calls `client.subscribe(MessageClass, handler, subscriptionId, durable)`. The client listens on `getChannelForMessage(MessageClass)` and calls `handler(wireMessage)` for each message.
6. A handler that resolves means "processed": acknowledge. A handler that rejects means "failed": ask `decideDelivery()` what to do and carry out the answer.
7. `QueueService.dispose()` calls `dispose()` on every client: close the connection there.

## API

`QueueClient` (abstract, extends `AsyncService`, implements `IInstanceCheck` and `IMappableService`):

| Member | Kind | Meaning |
| --- | --- | --- |
| `constructor(Options: IQueueConnectionOptions)` | | The `queue.connections` entry |
| `Options` | public field | The entry, as configured |
| `Name`, `ServiceName` | getters | `Options.name`; the key in the connection `Map` |
| `Log` | protected, `@Logger('queue')` | Queue logger |
| `Routing` | protected, `@Config('queue.routing')` | The routing table |
| `DefaultConnection` | protected, `@Config('queue.default')` | The connection a route item without a `connection` belongs to |
| `emit(message)` | abstract | Publish. Resolve only once the broker has taken custody (publisher confirm, receipt), so persistent jobs are delivered at least once |
| `subscribe(messageClass \| channel, callback, subscriptionId?, durable?)` | abstract, two overloads | Listen. With a class, listen on all its routed channels |
| `unsubscribe(messageClass \| channel, removeDurable?)` | abstract, two overloads | Stop listening; `removeDurable` also drops the durable subscription |
| `getChannelForMessage(message)` | public | Channels from `Routing` (of an array route, only this connection's items), or the connection's default channel. Throws `InvalidArgument` when a channel is missing in both |
| `getDeadLetterChannelForMessage(message)` | public | Dead-letter channel from `Routing`, or `Options.defaultQueueDeadLetterChannel` |
| `getMaxRetriesForMessage(message)` | public | The route's `maxRetries`, or `undefined`. `consume()` uses it for a job without a `RetryCount`, and `resolveDeliveryPolicy()` for every message |
| `getRouteOption(message, key)` | public | One option of the route (`backoff`, `onEventFailure`, `groupBy`, …), from the first item of this connection that declares it |
| `RedeliversFailedEvents` | public getter, `false` | `true` when a rejected event callback leads to a later redelivery instead of an ack. `queue.deduplicateEvents` refuses a connection that answers `false` ([Event deduplication](12-event-deduplication.md)); override it only when the broker redelivers |
| `__checkInstance__(options)` | public | `true` when `options[0].name` equals `Options.name`; used by `@PerInstanceCheck()` |

The message argument of these methods is a wire message or a message class.

## The transport contract

The queue relies on these rules. The [conformance suite](11-delivery-contract.md#testing-a-transport) checks most of them.

| Step | What the transport must do | Use |
| --- | --- | --- |
| Connect | Finish connecting in `resolve()`, and reject when the first connect fails. After a lost connection, connect again and restore every subscription | [`ConnectionLoop`](#keeping-a-connection) |
| Publish | Send the whole message as JSON to every channel. Resolve after the broker confirmed, reject when it did not. The [outbox](10-outbox.md) marks a row as published only on this promise | `getChannelForMessage()` |
| Publish headers | Copy `MessageId` and `Headers` to the broker's metadata, without the headers a transport writes itself | `QueueHeaders`, `withoutTransportHeaders()` |
| Subscribe | Give each `subscriptionId` on a topic its own copy, and keep it while the consumer is away when `durable` is `true`. Consumers of a queue channel share the messages | |
| Several handlers | Two classes on one queue channel share one stream: call every handler for each message, because a handler skips a message of another class and the message would be lost. Call them one after another and stop at the first that rejects; a retry starts again with the first, so a handler after one that always fails never runs. The AMQP, SQS and STOMP transports do this. Refuse a second, different handler of the same class | [`QueueSubscriptions`](#keeping-the-subscriptions) |
| Receive | Parse the JSON, make `CreatedAt` a luxon `DateTime` again, take `MessageId` from the metadata when the body has none, and let the broker's standard headers win over the body's | `parseQueueMessage()` |
| Bad body | A body that is not JSON, or not a JSON object (`null`, `5`, `[]`), never reaches the handler. `parseQueueMessage()` throws an `UnparseableMessageError` for it; decide it like a failure | `unparseableMessage()` |
| Success | Acknowledge after the callback resolved, never before | |
| Failure | Decide with the shared rule, then carry out the answer | `resolveDeliveryPolicy()`, `retryCountOf()`, `decideDelivery()` |
| Crash | Leave the delivery unsettled: no ack, nack, delete or retry. The broker gives it out again | `isCrash()` of `@spinajs/exceptions` |
| Dispose | Stop taking messages, reject what still waits to be sent, close the connection | |

`parseQueueMessage(body, headers, brokerId?)` does the whole "Receive" row. Pass the raw body as text, the broker's headers, and the broker's own id property when it has one (AMQP's `messageId`). The body's `MessageId` wins, then `brokerId`, then the `x-spinajs-message-id` header.

A failed ack must not count as a failed handler. The handler already ran, so log the error and let the broker redeliver.

### Declaring the options

`queue.connections` entries are checked against the `@OptionsSchema` of your class. `QUEUE_CONNECTION_KEYS` holds the keys that mean the same on every transport, with their defaults: `name`, the three default channels, `retryDelay` and `shutdownTimeout`. Spread it into your schema and add your own keys:

```ts
@OptionsSchema({
  type: 'object',
  required: ['name', 'host'],
  properties: { ...QUEUE_CONNECTION_KEYS, host: { type: 'string', minLength: 1 } },
})
```

`shutdownTimeout` is how long, in milliseconds, your `dispose()` should wait for handlers that are still running (default `10000`, `0` does not wait).

### Carrying out a decision

`resolveDeliveryPolicy(client, message)` returns the `DeliveryPolicy` of the message: `maxRetries`, `backoff` (a `DeliveryBackoff`), `deadLetterChannel` and `onEventFailure`. `decideDelivery(message, attempt, error, policy)` returns a `DeliveryDecision`, which is one of three:

| `action` | Fields | What the transport does |
| --- | --- | --- |
| `ack` | `dropped?`, `reason?` | Acknowledge. Log a warning when `dropped` is set |
| `retry` | `attempt`, `delayMs`, `headers`, `forced?` | Make the message available again after `delayMs`, with `headers` merged over the received ones. For a topic, only for the subscription that failed |
| `dead-letter` | `channel`, `reason`, `headers` | Publish the original body to `channel` with `headers` and `x-original-destination`. When `channel` is `undefined`, log a warning and drop the message |

For a retry and a dead letter, publish the copy first and acknowledge the original after the broker confirmed the copy. A crash between the two steps then gives a duplicate, not a lost message. Keep the original body, so the `MessageId` stays the same.

`forced` marks a redelivery the queue itself asked for; it does not raise the retry count. The rules behind each decision are in [Delivery contract](11-delivery-contract.md#the-decision).

### Keeping a connection

A transport whose client library does not reconnect by itself holds one `ConnectionLoop` for each connection. The loop knows whether the connection is up, lets callers wait for it, and runs one redial at a time. The transport dials and picks the delays, for example with `ResiliencePipelineBuilder` of `@spinajs/util`.

| Member | Meaning |
| --- | --- |
| `new ConnectionLoop(name)` | `name` is the connection name for the error texts |
| `up()` | Call it after every connect, once the subscriptions are restored. Releases the callers of `whenReady()`. Check in the same turn, with no `await` between, that the connection is still open, and fail the dial when it is not: a `lost()` before `up()` is ignored |
| `lost(redial?)` | Call it when the current connection drops, never for a late event of an earlier one; a second close event is ignored. `redial(signal)` dials until the connection is up and calls `up()` before it resolves, or the callers of `whenReady()` stay pending. Without `redial`, reconnect is off |
| `whenReady(timeoutMs?)` | Resolves once the connection is up. Rejects with `UnexpectedServerError` after `timeoutMs` (`0` or nothing: no limit), and at once when reconnect is off or `redial` gave up |
| `end(reason)` | Call it in `dispose()`. Aborts `Signal`, rejects every caller with `reason`, and ignores a connect that comes late: close that one yourself |
| `IsUp`, `Signal` | The state, and the signal to hand to the first connect and to a waiting publish |

```ts
// after a drop
this.Loop.lost((signal) => this.ReconnectPipeline.execute((ctx) => this.connect(ctx.Signal), { Signal: signal }));

// in emit(): a publish waits for the reconnect instead of failing
await this.Loop.whenReady(this.EmitReconnectTimeout);
```

### Keeping the subscriptions

`QueueSubscriptions` holds the subscriptions of one connection and the handlers on each. It does not talk to the broker: your transport starts the consumer of an entry and stops it.

```ts
protected Subscriptions = new QueueSubscriptions(QueueSubscription, (channel, id) => (isTopic(channel) && id ? `${channel}#${id}` : channel));
```

The second argument builds the key: subscriptions with one key share one consumer. The first is the class of the entries. To keep a consumer tag or a poll loop on the entry, pass a subclass of `QueueSubscription` with that property.

| Member | What it does |
| --- | --- |
| `add(target, channels, handler, { subscriptionId?, durable? })` | Adds the handler to every channel and returns the entries that got it. Start the ones that have no consumer yet. A target that has another handler on one of the channels throws `InvalidArgument`, and nothing is stored. The same handler again returns nothing |
| `remove(target, channels)` | Removes a message class from its channels, or everything on a channel given by name. Returns the entries nobody handles any more: stop those |
| `drop(target, entries)` | Undoes an `add()` whose consumer did not start. Returns the entries to stop, as `remove()` does |
| `all()`, `clear()` | A copy of the entries, for a reconnect. `clear()` also forgets them |
| `entry.run(message)` | Calls the handlers one after another and rejects with the first failure |

`run()` also rejects when the entry has no handler left, so such a message is never acked as handled. When your broker can deliver after an unsubscribe, look at `entry.handlers.size` first and give the message back to the broker: the failure path would drop an event.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Transport | `QueueClient`, many registrations, one per class; selected by class name from `queue.connections[].service`; lifetime from the class (`@PerInstanceCheck()` or `@NewInstance()`), or a factory registered under the class key (a new instance per resolve) | `BlackHoleQueueClient` (`@NewInstance()`), connection `black-hole` | `StompQueueClient` ([`@spinajs/queue-stomp-transport`](../queue-stomp-transport/README.md)), `AmqpQueueClient` ([`@spinajs/queue-amqp-transport`](../queue-amqp-transport/README.md)), `SqsQueueClient` ([`@spinajs/queue-sqs-transport`](../queue-sqs-transport/README.md)), `MemoryQueueClient` ([`@spinajs/queue/testing`](13-message-ids-and-headers.md#testing-with-the-memory-transport)); each is `@PerInstanceCheck()`. | Extend `QueueClient`, decorate `@Injectable(QueueClient)`, name the class in `service`. To extend a shipped transport, subclass it, decorate the subclass the same way and name the subclass. Change how a class is built with `DI.register(factory).as(TheClass)` |

`BlackHoleQueueClient` resolves every `emit()` and `subscribe()` at once and does nothing. Use it to drop messages a package emits that your app does not need.

### Transport: custom implementation

Implement `emit()`, both `subscribe()` overloads and both `unsubscribe()` overloads with one signature each (`string | Constructor<QueueMessage>`). Register the class before `QueueService` is first resolved: import its module at startup, with `import './in-process.js'`. An import used only as a type is removed by the compiler, and the class is then not registered.

This transport keeps messages in the memory of one process. A channel under `/topic/` gives every subscription a copy; any other channel is a queue. A restart loses every message, so use it for work you can afford to lose.

```ts sample
import { Autoinject, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Clock, TimerHandle } from '@spinajs/durable';
import { isCrash } from '@spinajs/exceptions';
import {
  IQueueMessage, QueueClient, QueueHandler, QueueHeaders, QueueSubscription, QueueSubscriptions, QueueSubscriptionTarget,
  decideDelivery, parseQueueMessage, resolveDeliveryPolicy, retryCountOf, unparseableMessage, withoutTransportHeaders,
} from '@spinajs/queue';

/** What this broker stores: the wire body and the headers of one copy. */
interface Delivery {
  body: string;
  headers: Record<string, string>;
}

const isTopic = (channel: string) => channel.startsWith('/topic/');

@PerInstanceCheck()
@Injectable(QueueClient)
export class InProcessQueueClient extends QueueClient {
  @Autoinject(Clock)
  protected Timers: Clock;

  // a named topic subscription gets its own copies; everything else on a channel shares one stream
  protected Subscriptions = new QueueSubscriptions(QueueSubscription, (channel, id) => (isTopic(channel) && id ? `${channel}#${id}` : channel));
  protected Scheduled = new Set<TimerHandle>();

  /** Copies on a queue channel nobody consumes yet; dead letters wait here too. */
  public Waiting = new Map<string, Delivery[]>();

  public async emit(message: IQueueMessage): Promise<void> {
    const headers = withoutTransportHeaders(message.Headers);
    if (message.MessageId) headers[QueueHeaders.MessageId] = message.MessageId;
    const delivery = { body: JSON.stringify(message), headers };
    for (const channel of this.getChannelForMessage(message)) this.schedule(channel, delivery, message.ScheduleDelay ?? 0);
  }

  public async subscribe(target: QueueSubscriptionTarget, handler: QueueHandler, subscriptionId?: string): Promise<void> {
    for (const { channel } of this.Subscriptions.add(target, this.channelsOf(target), handler, { subscriptionId })) {
      const waiting = this.Waiting.get(channel) ?? [];
      this.Waiting.delete(channel);
      for (const delivery of waiting) this.schedule(channel, delivery, 0);
    }
  }

  public unsubscribe(target: QueueSubscriptionTarget): void {
    this.Subscriptions.remove(target, this.channelsOf(target));
  }

  public async dispose(): Promise<void> {
    for (const timer of this.Scheduled) this.Timers.clearTimeout(timer);
    this.Scheduled.clear();
    this.Subscriptions.clear();
  }

  protected channelsOf(target: QueueSubscriptionTarget): string[] {
    return typeof target === 'string' ? [target] : this.getChannelForMessage(target);
  }

  protected schedule(channel: string, delivery: Delivery, delayMs: number, only?: QueueSubscription): void {
    const timer = this.Timers.setTimeout(() => {
      this.Scheduled.delete(timer);
      void this.dispatch(channel, delivery, only);
    }, delayMs);
    this.Scheduled.add(timer);
  }

  protected async dispatch(channel: string, delivery: Delivery, only?: QueueSubscription): Promise<void> {
    const subscriptions = only ? [only] : this.Subscriptions.all().filter((s) => s.channel === channel);
    if (subscriptions.length === 0 && !isTopic(channel)) {
      this.Waiting.set(channel, [...(this.Waiting.get(channel) ?? []), delivery]);
      return;
    }
    await Promise.all(subscriptions.map((s) => this.deliver(s, delivery)));
  }

  protected async deliver(subscription: QueueSubscription, delivery: Delivery): Promise<void> {
    let message: IQueueMessage;
    try {
      message = parseQueueMessage(delivery.body, delivery.headers);
    } catch (error) {
      this.onFailure(subscription, delivery, unparseableMessage(), error);
      return;
    }

    try {
      // each handler skips the messages of another class
      await subscription.run(message);
    } catch (error) {
      this.onFailure(subscription, delivery, message, error);
    }
  }

  protected onFailure(subscription: QueueSubscription, delivery: Delivery, message: IQueueMessage, error: unknown): void {
    const { channel } = subscription;
    if (isCrash(error)) {
      this.Log.error({ error, channel }, 'The consumer on ${channel} crashed, the delivery stays unsettled');
      return;
    }

    const decision = decideDelivery(message, retryCountOf(delivery.headers), error, resolveDeliveryPolicy(this, message));
    if (decision.action === 'ack') {
      this.Log.warn({ channel, messageName: message.Name, reason: decision.reason }, '${messageName} failed on ${channel} and is dropped: ${reason}');
      return;
    }

    const copy = { body: delivery.body, headers: { ...delivery.headers, ...decision.headers } };
    if (decision.action === 'retry') {
      // the failed subscription only: publishing to the topic again would reach every subscriber
      this.schedule(channel, copy, decision.delayMs, isTopic(channel) ? subscription : undefined);
      return;
    }

    if (!decision.channel) {
      this.Log.warn({ channel, messageName: message.Name }, '${messageName} failed on ${channel} and there is no dead-letter channel, it is dropped');
      return;
    }
    copy.headers[QueueHeaders.OriginalDestination] = channel;
    this.schedule(decision.channel, copy, 0);
  }
}
```

Name the class in the connection entry:

```ts title="config/queue.ts"
export default {
  queue: {
    default: 'in-process',
    connections: [
      {
        service: 'InProcessQueueClient',
        name: 'in-process',
        defaultQueueChannel: '/queue/jobs',
        defaultTopicChannel: '/topic/events',
        defaultQueueDeadLetterChannel: '/queue/dead',
        retryDelay: 200,
      },
    ],
  },
};
```

Then prove it with the shared cases (mocha). The harness drives an injected `FakeClock`, so no case waits. It has no `injectRaw` and no `redeliverUnsettled`, so the bad-body and crash cases show as pending:

```ts
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Clock } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';
import { QueueService } from '@spinajs/queue';
import { TransportHarness, conformanceRouting, deadLetterBody, describeQueueTransportConformance } from '@spinajs/queue/testing';
import { InProcessQueueClient } from './in-process.js';
import './in-process.js';

class HarnessConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      queue: {
        default: 'in-process',
        routing: conformanceRouting(),
        connections: [{ service: 'InProcessQueueClient', name: 'in-process', defaultQueueChannel: '/queue/jobs', defaultTopicChannel: '/topic/events', defaultQueueDeadLetterChannel: '/queue/dead' }],
      },
    };
  }
}

async function harness(): Promise<TransportHarness> {
  DI.clearCache();
  const clock = new FakeClock(0);
  DI.register(() => clock).as(Clock);
  DI.register(HarnessConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  const client = (await DI.resolve(QueueService)).get('in-process') as InProcessQueueClient;

  return {
    client,
    deliverAll: () => clock.advance(0),
    advance: (ms) => clock.advance(ms),
    deadLetters: async (channel) => (client.Waiting.get(channel) ?? []).map(({ body, headers }) => ({ message: deadLetterBody(body), headers })),
    dispose: async () => {
      await DI.dispose();
      DI.clearCache();
    },
  };
}

describeQueueTransportConformance('InProcessQueueClient', harness);
```

The optional third argument is a `ConformanceOptions`: its `skip` maps the title of a case your broker cannot run to the reason. `ConformanceCase` is the type of one case: its title, the function that runs it on a harness, and the optional harness method it needs. [Testing a transport](11-delivery-contract.md#testing-a-transport) lists the cases.

### Transport: extend a shipped one

Subclass the transport, register the subclass under `QueueClient`, and name the subclass in `service`. Overriding `getChannelForMessage()` changes channel naming for both publishing and subscribing.

```ts
import { Constructor, Injectable, PerInstanceCheck } from '@spinajs/di';
import { IQueueMessage, QueueClient, QueueMessage } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

// One broker shared by staging and production: prefix every channel with the environment.
@PerInstanceCheck()
@Injectable(QueueClient)
export class EnvPrefixedStompClient extends StompQueueClient {
  public getChannelForMessage(message: IQueueMessage | Constructor<QueueMessage>): string[] {
    const env = process.env.APP_ENV ?? 'dev';
    return super.getChannelForMessage(message).map((channel) => channel.replace(/^\/(queue|topic)\//, `/$1/${env}.`));
  }
}

// queue.connections: [{ service: 'EnvPrefixedStompClient', name: 'broker', host: '...' }]
```

`ClientId` of every transport is `clientId` of the entry, else `<app.name>-<APP_ENV>-<name>`; override `buildClientId()` to change it. AMQP sends it as the connection name and STOMP as the [client id](../queue-stomp-transport/05-client-id.md).

## Important behaviour

- **Lifetime matters.** Without `@PerInstanceCheck()`, `@NewInstance()` or a factory, a transport is a singleton: a second connection using the same class gets the first connection's instance and the `Map` holds one key, so `emit()` to the second connection throws `ConnectionNotFound`.
- **`@NewInstance()` clients are not disposed by DI.** `DefaultQueueService.dispose()` disposes them; disposing only the container does not.
- **The class is found by its name.** A bundler that renames classes breaks `service`; keep class names in bundled builds.
- **The client receives the wire message, not the class.** `QueueService` filters by `Name`, so several message types can share one channel and one subscription.
- **A rejected handler is the only failure signal.** The queue has already recorded the failure in the job row; the transport decides whether the message comes back.
- **`emit()` resolving is the delivery guarantee.** Resolve before the broker confirms only for non-persistent events.

## Best practices

- Implement `resolve()` and `dispose()` for connect and close; DI calls `resolve()` when the queue builds the client.
- Honour `Persistent`, `Priority` and the `Schedule*` fields when the broker supports them, and log a warning when it does not.
- Read route options through `resolveDeliveryPolicy()` and the `get…` methods instead of `Options` and `Routing`, so a route can override the connection.
- Read rotating secrets through a [credential provider](05-credential-providers.md) instead of `login` and `password`.

## Related

- [Connections and routing](02-connections-and-routing.md): the config a transport receives.
- [Credential providers](05-credential-providers.md): credentials fetched before each connect.
- [Lifetimes](../di/04-lifetimes.md): `@PerInstanceCheck()` and `__checkInstance__`.
- [Delivery contract](11-delivery-contract.md): the decision rules and the conformance cases.
- [Message ids and headers](13-message-ids-and-headers.md): the standard headers.
- [`@spinajs/queue-stomp-transport`](../queue-stomp-transport/README.md), [`@spinajs/queue-amqp-transport`](../queue-amqp-transport/README.md), [`@spinajs/queue-sqs-transport`](../queue-sqs-transport/README.md): shipped transports and their extension hooks.
