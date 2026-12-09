# Send each message to the right broker and channel

Message classes say nothing about brokers. Configuration does: `queue.connections` names the brokers, and `queue.routing` sends each message type, by class name, to a connection and a channel. Moving a job to another broker, splitting traffic or muting a package's events is a config change.

## When to use

- Jobs and events need different channels, or different brokers (a main broker and an audit broker).
- A heavy job type should get its own queue and its own workers.
- A package emits events your app does not need, and they should go nowhere.
- One message should reach two brokers, for example during a migration from one to the other.

## What you need

- Packages: `@spinajs/queue` and the transports you name in `service`, imported once at startup: `@spinajs/queue-stomp-transport`, [`@spinajs/queue-amqp-transport`](../../queue-amqp-transport/README.md) or [`@spinajs/queue-sqs-transport`](../../queue-sqs-transport/README.md).

## Steps

1. List the connections in `queue.connections`. Each entry names a transport class in `service` and a connection `name`, plus the transport's own keys. Give each a default queue channel (jobs), default topic channel (events) and dead-letter channel.
2. Set `queue.default` to the connection that gets every message without a route.
3. Add a route per message class name in `queue.routing`:
   - a string: a channel on `queue.default`;
   - an object: `{ connection, channel, deadLetterChannel }`, each optional;
   - an array: several destinations, each item belonging to its own connection.
4. Keep `black-hole` (`BlackHoleQueueClient`) in the list and route unwanted events to it.
5. Check a route with `QueueService.get(name).getChannelForMessage(MessageClass)`.

```ts sample
import { DI } from '@spinajs/di';
import { Event, Job, QueueEvent, QueueJob, QueueService } from '@spinajs/queue';

@Job()
export class RenderVideo extends QueueJob {
  public VideoId: string;

  public async execute() {
    return { url: `videos/${this.VideoId}.mp4` };
  }
}

@Event()
export class AuditTrailEvent extends QueueEvent {
  public Actor: string;
  public Action: string;
}

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
}

// config/queue.ts
export const config = {
  queue: {
    default: 'main',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'main',
        host: 'ws://activemq.internal:61614/ws',
        defaultQueueChannel: '/queue/jobs',
        defaultTopicChannel: '/topic/events',
        defaultQueueDeadLetterChannel: '/queue/jobs.dlq',
      },
      { service: 'AmqpQueueClient', name: 'audit', host: 'audit-broker.internal', defaultTopicChannel: '/topic/audit' },
      { service: 'BlackHoleQueueClient', name: 'black-hole' },
    ],
    routing: {
      // its own queue and dead-letter queue on the main broker
      RenderVideo: { channel: '/queue/video', deadLetterChannel: '/queue/video.dlq' },
      AuditTrailEvent: { connection: 'audit', channel: '/topic/audit/trail' },
      // emitted by @spinajs/email, not consumed in this app
      EmailSent: { connection: 'black-hole' },
      // both brokers, one channel on each
      OrderPlaced: [
        { connection: 'main', channel: '/topic/orders' },
        { connection: 'audit', channel: '/topic/audit/orders' },
      ],
    },
  },
};

export async function auditChannels() {
  const queue = await DI.resolve(QueueService);
  return {
    trail: queue.get('audit').getChannelForMessage(AuditTrailEvent),
    orders: queue.get('audit').getChannelForMessage(OrderPlaced),
    video: queue.get().getDeadLetterChannelForMessage(RenderVideo),
  };
  // { trail: ['/topic/audit/trail'], orders: ['/topic/audit/orders'], video: '/queue/video.dlq' }
}
```

## How it works

- When `QueueService` is first resolved, `@AutoinjectService('queue.connections', QueueClient)` builds one client per entry: the `QueueClient` registration whose class name equals `service`, with the whole entry as its options.
- `emit()`, `consume()` and `stopConsuming()` pick the connections from the route: the route's `connection`, or `queue.default` for a string, an object without `connection`, or no route at all.
- The transport picks the channel on its connection: the route's channel, or the connection's default queue channel for a job and default topic channel for an event, with a warning log when there is no route.
- An array route is split by connection: each connection sees only its own items. `OrderPlaced` goes to `/topic/orders` on `main` and to `/topic/audit/orders` on `audit`.

Every rule, with the dead-letter lookup: [Connections and routing](../02-connections-and-routing.md#how-it-works).

## Variations

- **Route by data, not by type.** Subclass `DefaultQueueService` and override `getConnectionsForMessage()`, for example to send each tenant's messages to its own broker; see [Route messages by tenant](../09-queue-service.md#route-messages-by-tenant).
- **Rename channels for all messages.** Subclass the transport and override `getChannelForMessage()`, for example to prefix every channel with the environment; see [Transport: extend a shipped one](../04-transports.md#transport-extend-a-shipped-one).
- **Rotating broker credentials.** Name a DI service in `credentialProvider` (STOMP); see [Credential providers](../05-credential-providers.md).
- **Delivery options per route.** The same route object carries `maxRetries`, `backoff`, `onEventFailure` and, for SQS FIFO queues, `groupBy`; see [Delivery contract](../11-delivery-contract.md#routing-options).

## Pitfalls

- **A string route never picks a connection.** `RenderVideo: 'video-broker'` sends to a channel called `video-broker` on `queue.default`. Use `{ connection: 'video-broker' }`.
- **Routes are keyed by class name.** Renaming a class drops its route without an error; the message falls back to the default channel with a warning log.
- **An unknown connection name throws** `ConnectionNotFound` on `emit()` and `ServiceNotFound` on `consume()`.
- **`emit()` to several connections is not atomic.** It sends one connection after the other; a failure leaves the earlier ones with the message. Use the [outbox](05-emit-with-your-transaction.md) when a failed send must be retried.
- **`QueueService.get(name)` returns `undefined` for an unknown name**, despite its return type.
- **A transport class must be imported** before `QueueService` is resolved, or `service` names a class DI does not know (`ServiceNotFound`).

## See also

- [Connections and routing](../02-connections-and-routing.md)
- [Transports](../04-transports.md)
- [Config-selected services](../../configuration/08-config-selected-services.md)
- [Retry failed jobs and dead-letter the rest](03-retry-and-dead-letter.md)
