# Fan out events and share jobs across workers

Route events to a `/topic/...` channel and every subscribing service gets its own copy through a RabbitMQ fanout exchange. Route jobs to a `/queue/...` channel and the worker processes share one durable queue, each job going to one of them. The client declares every exchange and queue itself, and `options.prefetch` sets how many messages each worker holds at once.

## When to use

- Several services react to one event, each at its own pace, and must not miss events while they restart.
- Slow jobs, such as image resizing, should spread over as many worker processes as you start.
- You want to know which exchanges and queues the app creates on the broker, and how to tune them.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-amqp-transport`, `@spinajs/di`.
- A connection set up as in [Connect to RabbitMQ over TLS](01-connect-over-tls.md).
- For the job part, job tracking set up as in [Run a background job](../../queue/recipes/01-run-a-background-job.md#what-you-need): a consumed job writes its tracking row.

## Steps

1. Define the event with `@Event({ durable: true })`, so every subscription to it keeps its queue while the listener is down.
2. Define the job with `@Job()` and an `execute()` method.
3. Route the event to a channel that starts with `/topic/` and the job to one that does not. Set `options.prefetch` on the connection.
4. In each listening service, call `QueueService.consume()` with a `subscriptionId` of its own. The `subscriptionId` becomes the name of the service's queue on the broker.
5. In each worker process, call `QueueService.consume()` for the job, without a callback: the queue runs `execute()`.
6. Emit with the static `emit()`. Pass `Persistent: true` for an event that must survive a broker restart.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Event, Job, QueueEvent, QueueJob, QueueService } from '@spinajs/queue';

@Event({ durable: true })
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
  public Total: number;
}

@Job()
export class ResizeProductImage extends QueueJob {
  public ImagePath: string;

  public async execute(): Promise<unknown> {
    console.log(`Resizing ${this.ImagePath}`);
    return { resized: true };
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    routing: {
      OrderPlaced: '/topic/orders',
      ResizeProductImage: '/queue/image-resize',
    },
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqp://rabbitmq.internal/shop',
        login: process.env.RABBIT_USER,
        password: process.env.RABBIT_PASSWORD,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        options: { prefetch: 4 },
      },
    ],
  },
};

// billing service
export async function startBilling() {
  const queue = await DI.resolve(QueueService);
  await queue.consume<OrderPlaced>(OrderPlaced, async (order) => console.log(`Invoicing order ${order.OrderId}`), 'billing-order-placed');
}

// warehouse service
export async function startWarehouse() {
  const queue = await DI.resolve(QueueService);
  await queue.consume<OrderPlaced>(OrderPlaced, async (order) => console.log(`Reserving stock for order ${order.OrderId}`), 'warehouse-order-placed');
}

// image worker: start as many processes as the load needs
export async function startImageWorker() {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(ResizeProductImage);
}

export async function placeOrder(orderId: number, total: number, images: string[]) {
  await OrderPlaced.emit({ OrderId: orderId, Total: total, Persistent: true });

  for (const imagePath of images) {
    await ResizeProductImage.emit({ ImagePath: imagePath });
  }
}
```

With this config the broker holds:

| Name | Kind | Declared by | Gets |
| --- | --- | --- | --- |
| `/topic/orders` | fanout exchange, durable | the first publish or subscribe | every `OrderPlaced` |
| `billing-order-placed` | queue, durable, bound to `/topic/orders` | `startBilling()` | a copy of every `OrderPlaced` |
| `warehouse-order-placed` | queue, durable, bound to `/topic/orders` | `startWarehouse()` | a copy of every `OrderPlaced` |
| `/queue/image-resize` | queue, durable | the first publish or subscribe | every `ResizeProductImage`, shared by the workers |

```mermaid
flowchart LR
  P["placeOrder()"] -->|OrderPlaced| X["exchange /topic/orders (fanout)"]
  X --> B["queue billing-order-placed"]
  X --> W["queue warehouse-order-placed"]
  B --> S1["billing service"]
  W --> S2["warehouse service"]
  P -->|ResizeProductImage| Q["queue /queue/image-resize"]
  Q --> W1["image worker 1"]
  Q --> W2["image worker 2"]
```

## How it works

- A channel that starts with `options.topicPrefix` (default `/topic/`) is a fanout exchange; any other channel is a work queue. The channel string is the exchange or queue name, slashes included. Each name is declared once per connection, again after a reconnect.
- A topic subscription with a `subscriptionId` consumes from a queue of that name. Replicas of one service that use the same `subscriptionId` share its queue, so each event reaches one replica of each service.
- A work queue has one consumer per client. Several worker processes compete for its messages; the broker hands each job to one of them.
- `options.prefetch` (default `1`) is the number of unacked messages each consumer may hold. A message is acked when its handler resolves.
- `QueueJob.emit()` sends jobs as persistent messages. `QueueEvent.emit()` leaves `Persistent` unset, so events are not written to disk unless you pass `Persistent: true`.

Every combination of `subscriptionId` and `durable`, and the hooks behind them: [Channel topology](../02-channel-topology.md).

## Variations

- **Every process gets every event.** Consume without a `subscriptionId` on an event declared without `durable`. Each process then gets a server-named exclusive queue, deleted when it disconnects; events emitted while it is down are lost to it.
- **Throughput over fairness.** Raise `options.prefetch` for many short jobs. Keep `1` for long jobs, so a busy worker does not hold jobs another worker could start.
- **Retire a durable subscription.** `stopConsuming()` keeps the queue, which keeps collecting events. To delete it, call `queue.get('rabbit').unsubscribe(OrderPlaced, true)` in a process that consumes it.
- **Quorum or priority queues.** Work queues are declared with `durable: true` only. Override `assertQueue()` in a subclass to add `x-queue-type: 'quorum'` or `x-max-priority`; see [Work queue declaration: custom implementation](../02-channel-topology.md#work-queue-declaration-custom-implementation).
- **Another topic prefix.** Set `options.topicPrefix`, for example to share the broker with apps that use another naming scheme.

## Pitfalls

- **Two services with one `subscriptionId` split the events** instead of each getting all of them. Give every consuming service its own name.
- **A second `consume()` of one class on one queue throws `InvalidArgument`**: a work queue has one subscription per connection. Call both handlers from one, or route an event through a topic with one `subscriptionId` per handler.
- **A durable subscription without `subscriptionId` throws `InvalidArgument`** at `consume()`.
- **Unrouted messages share the default channel.** Two unrouted events on `defaultTopicChannel` share one consumer, which receives and skips the other's messages. Route each consumed class to its own channel.
- **Delayed delivery is not supported.** `ScheduleDelay`, `ScheduleCron`, `SchedulePeriod` and `ScheduleRepeat` are ignored: the message goes out at once, with a warning.
- **`Priority` has no effect** on the default queues, which have no `x-max-priority`.
- **A queue that already exists with other arguments** makes the broker close the channel with `PRECONDITION_FAILED`, and every reconnect fails the same way. Use new names, or delete the old queues first.

## See also

- [Channel topology](../02-channel-topology.md)
- [Publishing](../03-publishing.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Retry and dead-letter messages on RabbitMQ](03-retry-and-dead-letter.md)
