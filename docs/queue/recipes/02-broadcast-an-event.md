# Notify several services with one event

When something happens in one service (a user signed up, an invoice was paid), emit one event and let every interested service react on its own. The emitter does not know who listens; each listener has its own subscription and its own handler.

## When to use

- Several services react to the same fact: billing creates a customer, the mailer sends a welcome email, analytics counts the signup.
- You want to add a listener later without touching the code that emits.
- A listener runs in another process and may be down for a while: it should get the events it missed.

## What you need

- Packages: `@spinajs/queue` and a transport, imported once at startup.
- A connection in `queue.connections` with a `defaultTopicChannel`, or a route for the event in `queue.routing`; see [Connections and routing](../02-connections-and-routing.md).

## Steps

1. Define the event: a class that extends `QueueEvent`, marked `@Event()`. Its public fields are the payload. `@Event({ durable: true })` makes every subscription to it durable.
2. Emit it with the static `UserRegistered.emit(values)`. It resolves once the transport took the message; nothing is tracked in the database.
3. In each listening service, call `QueueService.consume(UserRegistered, handler, subscriptionId)`. The handler is required for an event. The `subscriptionId` names the subscription; a durable one needs it.
4. Stop listening with `QueueService.stopConsuming(UserRegistered)`, for example when the process shuts down.

```ts sample
import { DI } from '@spinajs/di';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';

@Event({ durable: true })
export class UserRegistered extends QueueEvent {
  public UserId: number;
  public Email: string;
  public Plan: 'free' | 'pro';
}

// the service that owns users
export async function registerUser(userId: number, email: string, plan: 'free' | 'pro') {
  await UserRegistered.emit({ UserId: userId, Email: email, Plan: plan });
}

// billing service
export async function startBilling(createCustomer: (email: string, plan: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<UserRegistered>(UserRegistered, (event) => createCustomer(event.Email, event.Plan), 'billing');
}

// mailer service
export async function startWelcomeMails(sendWelcome: (email: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<UserRegistered>(UserRegistered, (event) => sendWelcome(event.Email), 'welcome-mails');
}

export async function stopWelcomeMails() {
  const queue = await DI.resolve(QueueService);
  await queue.stopConsuming(UserRegistered);
}
```

```ts title="config/queue.ts"
export default {
  queue: {
    routing: { UserRegistered: '/topic/users' },
  },
};
```

## How it works

- `emit()` builds a message with `Name: 'UserRegistered'` and `Type: 'EVENT'`, runs the [message hooks](../06-message-hooks.md), and sends it to every connection the event is routed to.
- `consume()` subscribes on each routed connection. On every delivery it skips messages whose `Name` is not the class name, builds a new `UserRegistered` through DI, copies the message onto it, and calls your handler.
- How a subscription maps onto the broker belongs to the transport: with a `subscriptionId`, AMQP gives each subscription its own queue, so `billing` and `welcome-mails` each get every event, and several replicas of one service share their subscription's queue. A durable subscription keeps the events emitted while its listener is down.

Emit and consume flows: [Events and jobs](../01-events-and-jobs.md#how-it-works).

## Variations

- **Several event types on one channel.** Route them to the same channel; each `consume()` handles only its own class, by `Name`.
- **Events from other packages.** `@spinajs/email`, `@spinajs/users` and `@spinajs/scheduler` emit events of their own (`EmailSent`, `UserEvent`, `ScheduleRunFailed`, ...). Consume them like your own, or route the ones you do not need to `black-hole`.
- **Retry a failed handler.** By default a failed event handler is dropped. Route the event with `{ onEventFailure: 'retry', maxRetries: 3 }` to retry it into the failing subscription only; see [Retry failed jobs and dead-letter the rest](03-retry-and-dead-letter.md#variations).
- **Handle each event once.** Brokers deliver at least once. With `queue.deduplicateEvents`, a named subscription runs its handler once per `MessageId`; see [Handle each event once](06-handle-each-event-once.md).

## Pitfalls

- **`consume()` without a handler succeeds for an event**, but every delivery then throws `InvalidArgument`. Always pass the handler.
- **A durable subscription without `subscriptionId` throws `InvalidArgument`** at `consume()`. Give each listening service a stable name.
- **A string route is a channel on `queue.default`**, not a connection name. Send an event to another connection with `{ connection, channel }`.
- **`stopConsuming()` stops every subscription of that class** on its connections, not one `subscriptionId`.
- **Renaming the class renames the event.** Routing and consumers match on the class name; old messages in the broker keep the old name and are skipped.

## See also

- [Events and jobs](../01-events-and-jobs.md)
- [Connections and routing](../02-connections-and-routing.md)
- [Event deduplication](../12-event-deduplication.md)
- [Run a background job and track its progress](01-run-a-background-job.md)
