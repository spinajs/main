# Publishing messages

`StompQueueClient.emit()` sends a job or event to every channel its route names and resolves only when the broker has confirmed each publish with a `RECEIPT` frame. Failed or unconfirmed publishes are retried with backoff; messages emitted while disconnected wait for the next connect, about four minutes with the defaults.

You do not call `emit()` directly: `QueueService.emit()`, `QueueJob.emit()` and `QueueEvent.emit()` from `@spinajs/queue` pick the connection and call it.

## How it works

1. `DefaultQueueService.emit(message)` picks the connections from `queue.routing.<Name>.connection` or `queue.default`, gives a job a `JobId` when it has none, and awaits `client.emit(message)` on each.
2. `StompQueueClient.emit(message)` calls `publishMessage(message)`, with a warning in the log when the connection is down. While `dispose()` waits for running handlers it still publishes (see [Dispose](01-stomp-connection.md#dispose)); once `dispose()` closes the connection it rejects with `UnexpectedServerError('Queue connection <name> is disposed')`.
3. `publishMessage(message)` resolves the channels with `getChannelForMessage(message)` from `QueueClient`:
   - `queue.routing.<Name>` as a string: that channel;
   - as an object: its `channel`, else the connection default;
   - as a list: each entry's channel, without duplicates;
   - no route: `defaultQueueChannel` for a job, `defaultTopicChannel` for an event, with a warning log.
4. It builds the STOMP headers (table below) and the body, `JSON.stringify(message)`.
5. For every channel at once it runs `EmitPipeline.execute(() => publishWhenConnected(channel, body, headers, message))`. `publishWhenConnected()` waits in `whenReady()` for the connection, at most `options.emitReconnectTimeout` (default `60000` ms), then calls `publishWithReceipt()`.
6. `publishWithReceipt()` adds a `receipt` header with a new UUID, registers `client.watchForReceipt()`, publishes, and resolves when the receipt arrives. After `receiptTimeout` it rejects with `UnexpectedServerError('Timeout waiting for broker receipt while publishing to <channel> ( <name> )')`.
7. `EmitPipeline`, built by `buildEmitPipeline()`, retries any failure of steps 5 and 6 with exponential backoff and jitter. When the retries run out, `emit()` rejects with the last error. `dispose()` ends the wait and the retries at once.

```mermaid
sequenceDiagram
  participant App
  participant QS as QueueService
  participant C as StompQueueClient
  participant P as EmitPipeline
  participant B as Broker
  App->>QS: GenerateInvoice.emit({ OrderId })
  QS->>C: emit(message)
  C->>C: getChannelForMessage(), headers, JSON body
  C->>P: execute(publishWhenConnected) per channel
  opt disconnected
    P->>P: whenReady(emitReconnectTimeout)
    B-->>C: CONNECTED
  end
  P->>B: SEND (receipt: uuid)
  B-->>P: RECEIPT
  P-->>C: resolved
  C-->>QS: resolved
  QS-->>App: JobId
```

## Message to STOMP frame

| Message field | STOMP header | Set when |
| --- | --- | --- |
| | `content-type: application/json` | always |
| | `receipt: <uuid>` | always, a new id per attempt |
| `JobId` | `correlation-id` | `JobId` is set; `QueueService` sets it on every job |
| `Persistent` | `persistent: true` | `Persistent` is `true`; `QueueJob.emit()` and the `QueueJob` constructor default it to `true`, `QueueEvent.emit()` does not |
| `Priority` | `priority` | `Priority` is not `0` |
| `ScheduleDelay` | `AMQ_SCHEDULED_DELAY` | set and not `0` |
| `SchedulePeriod` | `AMQ_SCHEDULED_PERIOD` | set and not `0` |
| `ScheduleRepeat` | `AMQ_SCHEDULED_REPEAT` | set and not `0` |
| `ScheduleCron` | `AMQ_SCHEDULED_CRON` | set and not empty |

The body is the whole message as JSON, including `Name`, `Type`, `RetryCount`, `Initiator` and your own fields. `CreatedAt`, a luxon `DateTime`, travels as an ISO string.

The `AMQ_SCHEDULED_*` headers are ActiveMQ's. ActiveMQ Classic applies them only with scheduler support on (`schedulerSupport="true"` on the broker); otherwise the message is delivered at once.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.routing.<Name>` | `string`, `{ channel?, deadLetterChannel?, connection? }` or a list of those | none | STOMP destinations, connection names | Where messages of class `<Name>` go. |
| `queue.connections[].defaultQueueChannel` | `string` | `undefined` | STOMP destination | Channel for jobs with no route. |
| `queue.connections[].defaultTopicChannel` | `string` | `undefined` | STOMP destination | Channel for events with no route. |
| `queue.connections[].receiptTimeout` | `number` (ms) | `options.receiptTimeout`, else `5000` | `> 0` | Wait for the receipt of one publish attempt. |
| `queue.connections[].options.receiptTimeout` | `number` (ms) | `5000` | `> 0` | Used when the top-level key is not set. |
| `queue.connections[].options.emitReconnectTimeout` | `number` (ms) | `60000` | `>= 0`; `0` waits without a limit | Wait of one publish attempt for the connection. |
| `queue.connections[].options.emitRetries` | `number` | `3` | integer `>= 0` | Retries after the first attempt; `0` disables retry. |
| `queue.connections[].options.emitRetryDelay` | `number` (ms) | `200` | integer `0`..`2147483647` | Delay before the first publish retry, doubled for each further one up to `30000`, with jitter. |

```ts
// config/queue.ts
export default {
  queue: {
    default: 'activemq',
    routing: {
      // jobs: a work queue, consumed by one worker
      GenerateInvoice: { channel: '/queue/invoices', deadLetterChannel: '/queue/invoices.dlq' },
      // events: a topic, delivered to every subscriber; sent to two channels
      OrderPlaced: ['/topic/orders', '/topic/audit'],
    },
    connections: [
      {
        service: 'StompQueueClient',
        name: 'activemq',
        host: 'ws://activemq:61614/ws',
        receiptTimeout: 3000,
        options: { emitRetries: 4, emitRetryDelay: 500 },
        defaultQueueChannel: '/queue/default',
        defaultTopicChannel: '/topic/default',
      },
    ],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Publish pipeline | `protected buildEmitPipeline(): ResiliencePipeline<void>`, built once per client | exponential retry, `emitRetries` attempts, jitter | circuit breaker, timeout, concurrency limit from `@spinajs/util` | Override in a subclass; see below |
| Message to frame | `protected publishMessage(message)` | the header table above | | Override, call `super.publishMessage()` with a changed message, or build your own headers and call `publishWithReceipt()` |
| One confirmed publish | `protected publishWithReceipt(channel, body, headers, message)` | receipt watch plus timeout | | Override to add headers to every frame, then call `super` |
| Receipt timeout | `protected get ReceiptTimeout()` | `receiptTimeout`, else `options.receiptTimeout` | | Override the getter |
| Channel routing | `public getChannelForMessage(message)` from `QueueClient` | `queue.routing`, then the connection defaults | | Override in a subclass, eg. to add a tenant prefix |

### Publish pipeline: custom implementation

Replace the pipeline when the defaults do not fit: here a circuit breaker makes emits fail at once while the broker keeps failing, instead of every caller waiting through four receipt timeouts. The breaker is outermost, so one `emit()` counts as one action; its state is shared by all emits of the connection.

`buildEmitPipeline()` runs in a field initializer of `StompQueueClient`, before your subclass's own fields exist. Read only `this.Options` in it. The subclass also changes the default of `options.emitRetries` to `2` with an [options schema](06-extending-the-stomp-client.md#websocket-custom-tls-and-handshake-headers) of its own.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { QueueClient } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';
import { BackoffType, ResiliencePipeline, ResiliencePipelineBuilder } from '@spinajs/util';

@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  properties: { options: { type: 'object', default: {}, properties: { emitRetries: { type: 'integer', default: 2 } } } },
})
export class FailFastStompClient extends StompQueueClient {
  protected buildEmitPipeline(): ResiliencePipeline<void> {
    return new ResiliencePipelineBuilder<void>()
      .addCircuitBreaker({ FailureRatio: 0.5, MinimumThroughput: 20, SamplingDuration: 30000, BreakDuration: 10000 })
      .addRetry({ MaxRetryAttempts: this.Options.options.emitRetries, Delay: 250, MaxDelay: 5000, BackoffType: BackoffType.Exponential, UseJitter: true })
      .build();
  }
}

// config/queue.ts: select the subclass by its class name
export const config = {
  queue: {
    default: 'activemq',
    connections: [
      {
        service: 'FailFastStompClient',
        name: 'activemq',
        host: 'ws://activemq:61614/ws',
        defaultQueueChannel: '/queue/default',
        defaultTopicChannel: '/topic/default',
      },
    ],
  },
};
```

### Message to frame: custom headers

Override `publishWithReceipt()` to stamp every frame. The sample adds the tenant and the emitting service, which ActiveMQ message selectors and broker-side tooling can read.

```ts sample
import { StompHeaders } from '@stomp/stompjs';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { IQueueMessage, QueueClient } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

@PerInstanceCheck()
@Injectable(QueueClient)
export class TenantStompClient extends StompQueueClient {
  protected publishWithReceipt(channel: string, body: string, headers: StompHeaders, message: IQueueMessage): Promise<void> {
    const tenant = (message as IQueueMessage & { TenantId?: string }).TenantId;

    return super.publishWithReceipt(
      channel,
      body,
      {
        ...headers,
        'x-emitted-by': process.env.SERVICE_NAME ?? 'unknown',
        ...(tenant ? { 'x-tenant': tenant } : {}),
      },
      message,
    );
  }
}
```

## Important behaviour

- `emit()` resolves only after a broker receipt on **every** routed channel. With a list route, a failure on one channel rejects `emit()` while the others may already be published.
- A retry re-sends the message with a new receipt id. A receipt that arrives after its timeout leaves a duplicate on the broker; consumers get it twice. `QueueService` skips a job whose tracking row is already terminal (`queue.deduplicate`, default `true`), except a repeating job: the duplicate of a `ScheduleCron`, `SchedulePeriod` or `ScheduleRepeat` message is a second schedule, and [every occurrence runs twice](../queue/01-events-and-jobs.md#important-behaviour). Make event handlers idempotent.
- While the broker is connected, one `emit()` takes at most `(emitRetries + 1) × receiptTimeout` plus the backoff delays: about 21 s with the defaults.
- While the broker is away, one `emit()` waits at most `(emitRetries + 1) × options.emitReconnectTimeout` plus the backoff delays, about four minutes with the defaults, then rejects. `emitReconnectTimeout: 0` waits until the broker is back or `dispose()` rejects it. The messages wait in memory, and their number has no limit.
- Messages that waited are sent concurrently on connect; their order on the broker is not guaranteed.
- A socket that drops in the middle of a publish makes the attempt throw or time out; the pipeline's next attempt waits for the reconnect (up to `options.emitReconnectTimeout`) instead of failing at once.
- `Priority: 0` and `ScheduleDelay: 0` are not sent: `0` means unset.
- `getChannelForMessage()` falls back to `defaultQueueChannel` or `defaultTopicChannel`. When that default is not configured either, `emit()` rejects with `InvalidArgument` and nothing is sent. A message buffered while disconnected is refused on the next connect.

## Best practices

- Route every job type to its own `/queue/...` channel; see [Consuming](03-consuming-retries-and-dead-letters.md#important-behaviour) for what classes that share a channel share.
- Keep `Persistent: true` on jobs (the default of `QueueJob.emit()` and of the `QueueJob` constructor). Set it on events only when losing one on a broker restart matters.
- Lower `receiptTimeout` and `emitRetries` for request paths that emit inline, so a slow broker does not hold the HTTP response for 20 s.
- With the [outbox](../queue/10-outbox.md), keep `(emitRetries + 1) × (emitReconnectTimeout + receiptTimeout)` plus the backoff delays below `queue.outbox.maxPublishMs`. The relay sends one row after another, and a row that takes longer can outlive its claim, so another relay publishes it too. The defaults do not fit: about four minutes against 10 s. `emitRetries: 1`, `emitReconnectTimeout: 2000` and `receiptTimeout: 2000` do, with at most about 8.3 s; the relay retries a failed row later. A message routed to several connections goes to one after another, so their times add up.
- Use `ScheduleDelay` for one-off delays and `ScheduleCron` for recurring jobs only on ActiveMQ with the scheduler on.

## Patterns and antipatterns

```ts
// Don't: fire and forget. A failed publish becomes an unhandled rejection and the job is lost silently.
void GenerateInvoice.emit({ OrderId: orderId });

// Do: await it, so a broker outage surfaces where you can handle it
const jobId = await GenerateInvoice.emit({ OrderId: orderId, RetryCount: 3 });
```

## Examples

### Send a reminder in 24 hours

```ts sample
import '@spinajs/queue-stomp-transport';
import { Job, QueueJob } from '@spinajs/queue';

@Job()
export class SendCartReminder extends QueueJob {
  public CartId: string;
  public Email: string;

  public async execute() {
    console.log(`Reminding ${this.Email} about cart ${this.CartId}`);
  }
}

// queue.routing.SendCartReminder: '/queue/cart-reminders' on an ActiveMQ connection
export async function scheduleCartReminder(cartId: string, email: string) {
  return SendCartReminder.emit({
    CartId: cartId,
    Email: email,
    RetryCount: 2,
    Priority: 4,
    ScheduleDelay: 24 * 60 * 60 * 1000,
  });
}
```

## Related

- [STOMP connection](01-stomp-connection.md): connect, reconnect and the `options` passthrough.
- [Consuming, retries and dead letters](03-consuming-retries-and-dead-letters.md): what happens to the message on the other side.
- [Extending the STOMP client](06-extending-the-stomp-client.md): registering a subclass like `FailFastStompClient`.
- [`@spinajs/queue`](../queue/README.md): `QueueService.emit()`, `queue.routing`, `queue.deduplicate`.
- [`@spinajs/util`](../util/README.md): `ResiliencePipelineBuilder` and its strategies.
