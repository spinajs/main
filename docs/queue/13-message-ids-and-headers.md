# Message ids and headers

Every message `QueueService.emit()` sends carries a `MessageId`, and any message can carry `Headers`. The id names one message across retries, redeliveries and transports, so logs and broker tools can follow it. Jobs are deduplicated by `JobId` (`queue.deduplicate`, see [Job tracking](03-job-tracking.md)); events by `MessageId` per named subscription only with `queue.deduplicateEvents` ([Event deduplication](12-event-deduplication.md)), and otherwise an event delivered twice is handled twice. Headers carry metadata outside the message's own fields: a trace context, a tenant, or the retry bookkeeping a transport writes.

## How it works

1. `emit()` sets `MessageId` to a random uuid v4 unless the message already has one. A caller-set id is kept as is. The id is written onto the object you pass, so emitting the same instance again sends the same `MessageId`.
2. For a job, `JobId` defaults to the `MessageId`. A caller-set `JobId` is kept, so the two can differ. `queue_jobs.JobId` is `varchar(36)`: a job with a caller-set `MessageId` longer than 36 characters needs an explicit `JobId`. `emit()` still returns the `JobId` for a job and `undefined` for an event.
3. The message body still carries both fields, since every transport sends the whole message as JSON. Each transport also maps them onto the broker's own metadata, so broker tools can see them:

   | Transport | `MessageId` | `Headers` |
   | --- | --- | --- |
   | AMQP | the `messageId` property and the `x-spinajs-message-id` header | AMQP headers |
   | STOMP | the `x-spinajs-message-id` header (STOMP's `message-id` belongs to the broker) | STOMP headers, except the frame headers (`destination`, `receipt`, `content-type`, `message-id`, …) |

4. On receipt the transport fills in `MessageId` from the broker metadata when the body has none (a message published with broker tools or a foreign producer), and merges the standard headers it finds on the delivery into `Headers`. The broker's values win, because retries and dead letters rewrite them. Other broker headers (`x-death`, `destination`, `subscription`, …) stay out of `Headers`.
5. `QueueMessage.hydrate()` copies both fields onto a message class instance, so a handler reads `this.MessageId` and `this.Headers`.

## Standard headers

`QueueHeaders` names the headers every transport writes and reads the same way:

| Key | Header | Written by |
| --- | --- | --- |
| `MessageId` | `x-spinajs-message-id` | `emit()` through the transport, and copied onto retries and dead letters |
| `RetryCount` | `x-retry-count` | The transport, on a retry and on a dead letter |
| `Error` | `x-error` | The transport, on a dead letter |
| `OriginalDestination` | `x-original-destination` | STOMP only for now, on a dead letter |
| `TraceParent` | `traceparent` | Reserved for tracing (W3C trace context) |
| `Tenant` | `x-spinajs-tenant` | The hook of `@spinajs/tenancy/queue`: the tenant the message was emitted in, or `*:<reason>` for the cross-tenant scope. A value the caller or a hook of a higher order wrote is replaced: the hook writes after them |
| `ForcedCount` | `x-forced-count` | The transport, on a forced redelivery (the [delivery decision](11-delivery-contract.md)), and `0` on the next other decision |

The tenant header is as trustworthy as the broker: whoever can publish to it, or call `QueueClient.emit()` directly and so skip the hooks, can name any tenant.

`RetryCount`, `ForcedCount`, `Error` and `OriginalDestination` belong to the transport: on publish, AMQP and STOMP drop them from `Headers`, so a received message emitted again does not carry a stale retry count. `readQueueHeaders(raw)` picks the standard headers out of a broker's raw headers as strings, and `withoutTransportHeaders(headers)` drops the transport's own; a custom transport calls them on receipt and on publish.

```ts sample
import { QueueEvent, Event } from '@spinajs/queue';

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
}

// a deterministic id: both emits of one order carry the same MessageId in logs and broker tools
export async function placeOrder(orderId: number, tenant: string) {
  await OrderPlaced.emit({ OrderId: orderId, MessageId: `order-placed:${orderId}`, Headers: { 'x-tenant': tenant } });
}
```

## Trace headers

`traceparent` and `tracestate` are standard headers, so every transport carries them: AMQP and STOMP as broker headers, the others in the JSON body with the rest of `Headers`.

- A direct `QueueService.emit()` publishes under a PRODUCER span `publish <MessageName>`, a child of the span active when you call it, and writes that span's `traceparent` (and `tracestate`, when the trace has one) into `Headers`. A message received and emitted again carries the trace it came from; `emit()` drops those trace headers (and `baggage`) and writes the new ones, and keeps every other header. With tracing not started the span has no ids and the headers you set stay as they are.
- An `emit()` that only writes an [outbox](10-outbox.md#tracing) row sends nothing: its PRODUCER span is named `create <MessageName>` instead, and the row carries that span's `traceparent`. The relay publishes the row later under a PRODUCER span `publish <MessageName>` of its own: the root of a new trace with a link to the `create` span (no link when the row's headers hold no valid `traceparent`). The relay leaves the row's trace headers as they are, so the `process` span of a relayed message is a child of the `create` span.
- `consume()` handles each delivery under a CONSUMER span `process <MessageName>`. For an ordinary message it is a child of the `publish` (or `create`) span, so one request and the work it queued share one trace.
- A delayed, repeating or cron message (`ScheduleCron` set, or `ScheduleDelay`, `SchedulePeriod` or `ScheduleRepeat` above 0, see `isScheduledDelivery()`) is delivered long after the request that scheduled it, or again and again. Each of its deliveries is the root of a new trace, with a link to the `publish` (or `create`) span, so the scheduling trace neither stays open nor grows without end. The rule reads the message, not the broker: on a transport that ignores the schedule (AMQP today, SQS until it sends a delay) the delivery arrives at once and is still a linked root.
- A missing or malformed `traceparent` never fails a delivery: the `process` span starts a new trace.
- A redelivery of a failed job is an ordinary delivery: a child of the original `publish` (or `create`) span.
- A delivery that ends in `RedeliverLater` (thrown by the handler, or by the queue for a duplicate whose first copy is still being handled) did not fail: its `process` span gets no `error.type` and no ERROR status, and carries `spina.queue.redelivery: true` instead. The next delivery of the message gets a `process` span of its own.

| Span | Kind | `messaging.operation.type` | `messaging.operation.name` |
| --- | --- | --- | --- |
| `publish <MessageName>` | PRODUCER | `send` | `publish` |
| `create <MessageName>` | PRODUCER | `create` | `create` |
| `process <MessageName>` | CONSUMER | `process` | `process` |

All three spans carry `messaging.system: 'spinajs'` (one emit may reach several transports), `messaging.destination.name` (the message name, since one emit may go to several connections and channels) and `messaging.message.id`. A failed publish or handler sets `error.type` and an ERROR status to the error's class name, never its message: a handler's error may embed the payload or a statement's parameters. The message is in the log line that carries the same trace id.

## Testing with the memory transport

`@spinajs/queue/testing` ships `MemoryQueueClient`, a transport without a server, and `describeQueueTransportConformance`, the shared transport cases (mocha).

```ts
queue: {
  default: 'memory',
  connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test', options: { broker: 'test', deferred: true } }],
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `options.broker` | `'default'` | Clients that name the same broker share subscribers. `MemoryBroker.drop(name)` forgets one |
| `options.deferred` | `false` | `false`: an event reaches every subscriber of the broker during `emit()`; a job is only recorded, and `deliver(message)` hands it to this client's subscribers. `true`: `emit()` only queues, `deliverAll()` delivers |

The entry is checked by an [options schema](../configuration/06-schema-validation.md#options-schemas) on the class, also when a test builds the client with `new MemoryQueueClient({ service, name, options })`: `deferred` is a boolean (`'true'` and `'false'` are converted), `broker` a string, `retryDelay` an integer `>= 0`, and any other value throws `InvalidConfiguration`. The other keys of a connection entry (`host`, `login`, …) are accepted and ignored, so a test can swap the `service` of a real connection. A subclass declares only the options it adds:

```ts
@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema({ type: 'object', properties: { latency: { type: 'integer', minimum: 0, default: 0 } } })
export class SlowMemoryQueueClient extends MemoryQueueClient {}
```

With `deferred: true` the client behaves like a broker that you drive by hand. It starts no timers and takes time from the injected `Clock` (`@spinajs/durable`); register a `FakeClock` to move it:

- `published` lists every message the client accepted, in order. Nothing removes an entry. A subscriber receives a copy whose `Headers` also carry `x-spinajs-message-id`, as on AMQP and STOMP, and, on a retried copy, the headers of the [delivery decision](11-delivery-contract.md).
- `deliverAll()` delivers the queued messages that are due, in publish order, by channel. An event goes to every subscription on its channel, except that subscriptions sharing a `subscriptionId` compete for one copy, as consumers of one durable queue do. A job goes to the first subscription. A job waits in its queue until a consumer subscribes; an event nobody listens to is dropped.
- `wireCopy(message)` returns the copy a broker round trip makes: emit it, or `deliver()` it, to hand the client the same message again.
- A message is settled only after its callback resolved. When the callback rejects, deferred mode executes the delivery decision on the injected `Clock`: a failed event is dropped unless its route says `onEventFailure: 'retry'`, and a failed job is retried `RetryCount` times (or the route's `maxRetries`) and then dead-lettered into `deadLettered`. A retry is due once its delay has passed, and goes to the subscription that failed for an event, to whoever consumes the channel by then for a job. A rejection with `crash: true` leaves the delivery queued as it was. Messages published during a `deliverAll()` wait for the next call.

A transport package proves its semantics by running the conformance cases against its own harness:

```ts
import { describeQueueTransportConformance } from '@spinajs/queue/testing';

describeQueueTransportConformance('MyTransport', async () => ({
  client,                         // a connected QueueClient with default queue and topic channels
  deliverAll: () => drainBroker(),
  advance: (ms) => clock.advance(ms),
  deadLetters: (channel) => readDeadLetters(channel),
  dispose: () => client.dispose(),
}));
```

The suite reads its channels from the client's `defaultQueueChannel`, `defaultTopicChannel` and `defaultQueueDeadLetterChannel`. Besides an ack on success and a `MessageId` and `Headers` round trip, it covers retries, dead letters, delays and dropped events; [Testing a transport](11-delivery-contract.md#testing-a-transport) lists the cases and the routing a harness passes.
