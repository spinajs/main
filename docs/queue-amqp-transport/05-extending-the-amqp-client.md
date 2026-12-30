# Extending the AMQP client

`AmqpQueueClient` is registered under the `QueueClient` token and selected per connection by class name. Subclass it to change how it connects, declares topology, publishes or handles failures, then name the subclass in `service`. You can also swap the class for every `AmqpQueueClient` connection at once, without touching config.

## How it works

1. **Registration.** `@Injectable(QueueClient)` adds `AmqpQueueClient` to the `QueueClient` list when the package is imported. `@PerInstanceCheck()` with `__checkInstance__()` from `QueueClient` keys cached instances by the entry `name`. The package also registers a [factory](06-client-factory.md) under the `AmqpQueueClient` key.
2. **Your subclass.** Decorate it `@Injectable(QueueClient)`; `@Injectable()` does not carry over from the parent. Decorate it `@NewInstance()` as well; see [Important behaviour](#important-behaviour).
3. **Import.** The decorators run when the module is imported. Import it from the app entry or a bootstrapper before `QueueService` resolves.
4. **Select.** Set `service: '<ClassName>'` on the `queue.connections` entries that should use it. `@AutoinjectService` compares `service` with the class name of each `QueueClient` registration and throws `ServiceNotFound('Service <name> is not registered in DI container')` when none matches.
5. **Build.** `@AutoinjectService` checks the entry against the options schema of `AmqpQueueClient` and of the subclass, when it has one. DI calls `new Subclass(entry)` with the checked copy and then `resolve()`, which connects. The factory of `AmqpQueueClient` does not run for a subclass.
6. **Use.** `DefaultQueueService` keeps the instance in its `Connections` map under the entry `name` and calls `emit()`, `subscribe()`, `unsubscribe()` and `dispose()` on it.

```mermaid
sequenceDiagram
  participant App
  participant DI
  participant QS as DefaultQueueService
  participant S as AuditedAmqpQueueClient
  App->>App: import './queue/AuditedAmqpQueueClient.js'
  App->>DI: resolve(QueueService)
  DI->>DI: queue.connections[i].service === 'AuditedAmqpQueueClient'
  DI->>S: new AuditedAmqpQueueClient(entry)
  DI->>S: resolve() -> connect()
  DI-->>QS: Connections.set(entry.name, client)
  QS->>S: emit(), subscribe(), dispose()
```

### Two ways to plug in

| Goal | Registration | Config | Factory runs |
| --- | --- | --- | --- |
| Use the subclass on chosen connections | `@Injectable(QueueClient)` on the subclass | `service: 'MySubclass'` on those entries | no |
| Use the subclass on every `service: 'AmqpQueueClient'` connection | `DI.register(MySubclass).as(AmqpQueueClient)` | unchanged | no |
| Keep the factory for the subclass | `DI.register(myFactory).as(MySubclass)`; see [Client factory](06-client-factory.md) | `service: 'MySubclass'` | yours |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.connections[].service` | `string` | none, required | class name of a `QueueClient` registration | Selects the class for the entry. |
| `queue.connections[].options.<custom key>` | any | none | any, or what your `@OptionsSchema` allows | Reaches the instance as `this.Options.options.<key>`. Also passed to amqplib as a socket option. |
| `queue.connections[].<custom key>` | any | none | any, or what your `@OptionsSchema` allows | Reaches the instance as `this.Options.<key>`; redeclare `Options` with your own type, as below. A key no `@OptionsSchema` declares is logged as a warning. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Queue transport | `QueueClient`, selected by class name from `queue.connections[].service`; `@PerInstanceCheck()` keyed by `name` | `AmqpQueueClient` | `BlackHoleQueueClient` (`@spinajs/queue`), `StompQueueClient` (`@spinajs/queue-stomp-transport`), `SqsQueueClient` (`@spinajs/queue-sqs-transport`), your subclass, your own `QueueClient` | Register a class `@Injectable(QueueClient)` and name it in `service` |
| `AmqpQueueClient` key | the `AmqpQueueClient` class; factory, new instance per resolve | the [client factory](06-client-factory.md) | your class or factory | `DI.register(X).as(AmqpQueueClient)`; the last registration wins |
| Connection | `createConnection()`, `buildConnectionTarget()`, `connectOptionsFromFields()`, `connect()` | see [AMQP connection](01-amqp-connection.md) | | Override |
| Reconnect | `ReconnectDelay` getter, `onConnectionLost()`, `scheduleReconnect()` | fixed delay, forever | | Override |
| Topology | `isTopic()`, `TopicPrefix`, `assertQueue()`, `assertExchange()`, `assertSubscriptionQueue()`, `Prefetch`, `startConsumer()` | see [Channel topology](02-channel-topology.md) | | Override |
| Publish | `buildEmitPipeline()`, `publishMessage()`, `publishToChannel()`, `publishWithConfirm()`, `warnOnUnsupportedScheduling()` | see [Publishing](03-publishing.md) | | Override |
| Failure handling | `handleFailedMessage(msg, message, descriptor, err, consumeChannel?)`, `executeDecision(msg, message, descriptor, decision, consumeChannel?)`, `executeCopy(msg, message, descriptor, decision, consumeChannel?)`, `retryJob(msg, message, descriptor, decision, consumeChannel?)`, `requeueMessage(channel, msg)`, `requeueLater(channel, msg, delay)`, `deadLetterRaw(msg, dlq, channel, headers, consumeChannel?)`, `assertRetryQueue(workQueue, delay, durable)`, `settleMessage()` | see [Retry and dead-letter](04-retry-and-dead-letter.md) | | Override. There is no `retryBackoff()`: set the route's `backoff`, or see [A retry schedule of your own](#a-retry-schedule-of-your-own) |
| Event redelivery | `RedeliversFailedEvents` (public getter) | `true`: every subscription has a queue to retry into | | Override only with a failure path that cannot redeliver an event; `queue.deduplicateEvents` refuses a connection that answers `false` |
| Public API | `emit()`, `subscribe()`, `unsubscribe()`, `dispose()`, `resolve()` | | | Override and call `super` |
| Routing | `getChannelForMessage()`, `getDeadLetterChannelForMessage()` (from `QueueClient`) | `queue.routing` lookup | | Override |
| Logger | `protected Log`, `@Logger('queue')` (from `QueueClient`) | the `queue` logger | | Configure `logger.rules` for `queue` |

Protected state a subclass can read:

| Member | Type | Holds |
| --- | --- | --- |
| `Options` (public) | `IAmqpConnectionOptions` | The checked connection entry, defaults and custom keys included. Its `options` key is typed `IAmqpClientOptions` |
| `ClientId` (public getter) | `string` | `Options.clientId ?? Options.name` |
| `IsConnected` (public getter) | `boolean` | `true` between a successful connect and a drop or dispose |
| `Connection` | amqplib `ChannelModel` | The current connection |
| `PublishChannel` | amqplib `ConfirmChannel` | Channel for publishing with confirms |
| `ConsumeChannel` | amqplib `Channel` | Channel for consumers and acks |
| `Subscriptions` | [`QueueSubscriptions<AmqpSubscription>`](../queue/04-transports.md#keeping-the-subscriptions) | Subscriptions by channel (by channel and `subscriptionId` for a topic with one), each with the callbacks of every message class on it; started again on reconnect |
| `AssertedQueues`, `AssertedExchanges`, `AssertedRetryQueues` | `Set<string>` | Names declared on the current connection |
| `PendingEmits` | array | Emits waiting for a connection |
| `EmitPipeline` | `ResiliencePipeline<void>` | The publish pipeline |
| `RefusedCopies` | `RefusedCopies` | Retry copies and dead letters the broker refused, by queue and message id; a redelivery replays the decision without running the handler. Also holds the timers of the deliveries waiting for a requeue; `dispose()` clears both |
| `Running` | `TaskTracker` | Deliveries whose handler runs or whose copy is being published; `dispose()` waits for them through `waitForRunning()` |
| `Routing` | `IQueueMessageRoutingOptions` | `queue.routing` (from `QueueClient`) |

### Queue transport: custom implementation

The sample stamps every published message with the sending service and tenant in AMQP headers, logs how long each handler took, and reads a custom `serviceName` key from the connection entry. `@OptionsSchema` declares that key; the keys of `AmqpQueueClient` stay checked and defaulted.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Constructor, Injectable, NewInstance } from '@spinajs/di';
import { IQueueMessage, QueueClient, QueueMessage } from '@spinajs/queue';
import { AmqpQueueClient, IAmqpConnectionOptions } from '@spinajs/queue-amqp-transport';
import { Options } from 'amqplib';

interface AuditedConnectionOptions extends IAmqpConnectionOptions {
  serviceName: string;
}

@NewInstance()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  required: ['serviceName'],
  properties: { serviceName: { type: 'string', minLength: 1 } },
})
export class AuditedAmqpQueueClient extends AmqpQueueClient {
  declare public Options: AuditedConnectionOptions;

  protected async publishToChannel(channel: string, buffer: Buffer, options: Options.Publish): Promise<void> {
    const message = JSON.parse(buffer.toString()) as IQueueMessage & { TenantId?: string };

    await super.publishToChannel(channel, buffer, {
      ...options,
      appId: this.Options.serviceName,
      headers: { ...options.headers, 'x-tenant-id': message.TenantId ?? 'none' },
    });
  }

  public async subscribe(
    channelOrMessage: string | Constructor<QueueMessage>,
    callback: (e: IQueueMessage) => Promise<void>,
    subscriptionId?: string,
    durable?: boolean,
  ): Promise<void> {
    const timed = async (message: IQueueMessage) => {
      const started = Date.now();
      try {
        await callback(message);
      } finally {
        this.Log.info({ messageName: message.Name, ms: Date.now() - started }, 'Handled ${messageName} in ${ms} ms');
      }
    };

    return super.subscribe(channelOrMessage, timed, subscriptionId, durable);
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'AuditedAmqpQueueClient',
        name: 'rabbit',
        host: 'amqp://rabbitmq.internal',
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        serviceName: 'billing-api',
      },
    ],
  },
};
```

`QueueService.consume()` calls `subscribe()` with a message class and a raw caller with a channel string, so an override of `subscribe()` or `unsubscribe()` takes `string | Constructor<QueueMessage>`, as `AmqpQueueClient` does.

### A retry schedule of your own

`retryBackoff(attempt)` is gone. A subclass that still defines it compiles, unless it marks the method `override`, but nothing calls it: its schedule is silently replaced by the route's `backoff`. A `fixed` or `exponential` backoff, capped with `maxDelayMs`, covers most schedules in configuration. For any other schedule, override `retryJob()` and change the delay of a counted retry. Leave a forced one (`decision.forced`, the queue's own `RedeliverLater`) as it is: its delay is the one the queue asked for.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { DeliveryDecision, IQueueMessage, QueueClient } from '@spinajs/queue';
import { AmqpQueueClient, AmqpSubscription } from '@spinajs/queue-amqp-transport';
import { Channel, ConsumeMessage } from 'amqplib';

const RETRY_SCHEDULE_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

type RetryDecision = Extract<DeliveryDecision, { action: 'retry' }>;

@NewInstance()
@Injectable(QueueClient)
export class ScheduledRetryAmqpQueueClient extends AmqpQueueClient {
  protected retryJob(msg: ConsumeMessage, message: IQueueMessage, descriptor: AmqpSubscription, decision: RetryDecision, consumeChannel?: Channel): Promise<void> {
    const delayMs = decision.forced ? decision.delayMs : RETRY_SCHEDULE_MS[Math.min(decision.attempt, RETRY_SCHEDULE_MS.length) - 1];
    return super.retryJob(msg, message, descriptor, { ...decision, delayMs }, consumeChannel);
  }
}
```

Each distinct delay creates one retry queue, so keep the schedule to a few values.

### Swap the class for every AMQP connection

Register the subclass under the `AmqpQueueClient` key. It is the last registration under that key, after the factory, so it wins. Every entry with `service: 'AmqpQueueClient'` then builds the subclass; config stays as it is.

```ts sample
import '@spinajs/queue-amqp-transport';
import { DI, NewInstance } from '@spinajs/di';
import { AmqpQueueClient } from '@spinajs/queue-amqp-transport';

@NewInstance()
export class SlowReconnectAmqpQueueClient extends AmqpQueueClient {
  protected get ReconnectDelay(): number {
    return 30_000;
  }
}

DI.register(SlowReconnectAmqpQueueClient).as(AmqpQueueClient);
```

## Important behaviour

- A subclass without `@Injectable(QueueClient)` is not found by `service`: `@Injectable()` registers only the class it decorates.
- `service` is matched against `class.name`. A minifier that renames classes breaks the lookup; keep class names in production builds.
- The `@PerInstanceCheck()` lifetime is inherited: two `queue.connections` entries naming the same subclass get one instance each, matched by `name`.
- A subclass resolved by DI skips the [client factory](06-client-factory.md), so `ClientId` is `clientId` from config, else `name`, not `<app>-<env>-<name>`.
- The class holds no defaults of its own. A subclass built outside `queue.connections`, with `new` or `DI.resolve(MySubclass, [entry])`, needs `checkOptions(MySubclass, entry)` from `@spinajs/configuration` around the entry; `DI.resolve(AmqpQueueClient, [entry])` does that in the client factory.
- A subclass schema adds keys and may change a default. It cannot relax a rule of `AmqpQueueClient`.
- `buildEmitPipeline()` runs from a field initializer of `AmqpQueueClient`, before the subclass's own fields are set. Read only `this.Options` in it.
- `AmqpSubscription` is the type of the stored subscriptions and of the `descriptor` argument of `startConsumer()` and the failure hooks. It is a `QueueSubscription` of `@spinajs/queue` with `queue`, `consumerTag` and `started`.
- Overrides of the `assert*` methods must keep adding names to the `Asserted*` sets, or every publish declares again (one broker round trip each). The exception is `assertRetryQueue()` for a non-durable queue, which declares again on purpose to renew the queue's `x-expires`.
- The failure hooks take the subscription, not the channel name: `descriptor.channel` is the subscribed channel and `descriptor.queue` the broker queue it consumes. `retryJob()` takes the retry decision of `decideDelivery()`, and `deadLetterRaw()` the full header map of the dead letter.

## Best practices

- Override the narrowest hook: the route's `backoff` rather than `retryJob()`, `executeDecision()` rather than `handleFailedMessage()`, `assertQueue()` rather than `startConsumer()`.
- Call `super` and add to it, so fixes in `AmqpQueueClient` still reach your subclass.
- Put custom keys under `options` only when amqplib does not know them as socket options; `this.Options.<key>` keeps them out of the socket call.
- Test a subclass without a broker by overriding `createConnection()` to return a fake, as `test/amqp-transport.unit.test.ts` does, and build it with `checkOptions()`.

## Patterns and antipatterns

```ts
// Don't: no @Injectable(QueueClient); service: 'TracedAmqpQueueClient' throws ServiceNotFound
export class TracedAmqpQueueClient extends AmqpQueueClient {}

// Do: register the subclass under QueueClient, with one instance per connection entry
@NewInstance()
@Injectable(QueueClient)
export class TracedAmqpQueueClient extends AmqpQueueClient {}
```

## Examples

### Test a subclass without a broker

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { QueueClient } from '@spinajs/queue';
import { AmqpQueueClient } from '@spinajs/queue-amqp-transport';
import { ChannelModel, Options } from 'amqplib';

@NewInstance()
@Injectable(QueueClient)
export class InMemoryAmqpQueueClient extends AmqpQueueClient {
  public published: { exchange: string; routingKey: string; body: string }[] = [];

  protected async createConnection(_target: string | Options.Connect, _socketOptions: Record<string, unknown>): Promise<ChannelModel> {
    const channel = {
      prefetch: async () => undefined,
      assertQueue: async (name: string) => ({ queue: name }),
      assertExchange: async (name: string) => ({ exchange: name }),
      bindQueue: async () => undefined,
      consume: async () => ({ consumerTag: 'test' }),
      publish: (exchange: string, routingKey: string, content: Buffer, _options: unknown, done: (err: unknown) => void) => {
        this.published.push({ exchange, routingKey, body: content.toString() });
        done(null);
        return true;
      },
      close: async () => undefined,
    };

    return {
      on: () => undefined,
      createConfirmChannel: async () => channel,
      createChannel: async () => channel,
      close: async () => undefined,
    } as unknown as ChannelModel;
  }
}
```

## Related

- [Client factory](06-client-factory.md): the factory behind `service: 'AmqpQueueClient'` and how to keep one for a subclass.
- [AMQP connection](01-amqp-connection.md), [Channel topology](02-channel-topology.md), [Publishing](03-publishing.md), [Retry and dead-letter](04-retry-and-dead-letter.md): each hook in context, with a sample.
- [`@spinajs/queue`](../queue/README.md): the `QueueClient` contract for writing a transport from scratch.
- [`@spinajs/di`](../di/README.md): `@Injectable`, lifetimes and factories.
- [`@spinajs/configuration`](../configuration/README.md): `@AutoinjectService`, which selects the class by `service`.
