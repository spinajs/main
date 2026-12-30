# `@spinajs/queue-stomp-transport`

STOMP-over-WebSocket transport for the [`@spinajs/queue`](../queue) module. Publishes and consumes queue messages ( jobs & events ) on a STOMP broker such as ActiveMQ, with broker receipts, reconnect, durable subscriptions, job retries and dead-letter routing.

## Documentation

Full documentation lives in [`docs/queue-stomp-transport`](../../docs/queue-stomp-transport/README.md):

- [STOMP connection](../../docs/queue-stomp-transport/01-stomp-connection.md)
- [Publishing messages](../../docs/queue-stomp-transport/02-publishing-messages.md)
- [Consuming, retries and dead letters](../../docs/queue-stomp-transport/03-consuming-retries-and-dead-letters.md)
- [Credential providers](../../docs/queue-stomp-transport/04-credential-providers.md)
- [Client id](../../docs/queue-stomp-transport/05-client-id.md)
- [Extending the STOMP client](../../docs/queue-stomp-transport/06-extending-the-stomp-client.md)

Requires ActiveMQ **Classic** ( tested: 6.1.4 ) with `schedulerSupport="true"`. Without the scheduler, retry
backoff and `ScheduleDelay` are silently ignored. Compose, broker config, replicas, DLQ handling, security and
monitoring: [ACTIVEMQ.md](ACTIVEMQ.md).

```ts
import '@spinajs/queue-stomp-transport';

// config/queue.ts
export default {
  queue: {
    default: 'activemq',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'activemq',
        host: 'ws://localhost:61614/ws',
        defaultQueueChannel: '/queue/default',
        defaultTopicChannel: '/topic/default',
      },
    ],
  },
};
```

## Connection options

The entry is checked when the connection is built: a missing `host` or a value out of range fails the boot with `InvalidConfiguration`. Every key and its bounds: [STOMP connection](../../docs/queue-stomp-transport/01-stomp-connection.md#configuration).

| Key | Meaning | Default |
|---|---|---|
| `options.prefetch` | Max unacked messages the broker delivers to this connection (`activemq.prefetchSize`). A worker sets it to its slot count so it never holds more jobs than it can run. Applies to every subscription on the connection, so keep job queues and event topics on separate connections if they need different values. | `1` |
| `retryDelay` | Base delay in ms when the route has no `backoff`; retry n waits `retryDelay * 2^(n-1)` | `0` |
| `options.virtualTopics` | A named subscription of `/topic/VirtualTopic.<name>` consumes `/queue/Consumer.<subscriptionId>.VirtualTopic.<name>`, so failed events can be retried for that subscriber only. | `false` |
| `options.clientIdSuffix` | Appended to the STOMP client-id ( `<clientId>-<suffix>` ). ActiveMQ refuses two connections with one client-id, so every replica needs a stable unique suffix. Falls back to env `QUEUE_INSTANCE_ID`. | unset |
| `clientId` | Base client-id. Unset: `<app.name>-<APP_ENV>-<name>`. Set it to the old id before an upgrade from 3.x when you consume topics durably: [Client id](../../docs/queue-stomp-transport/05-client-id.md#upgrading-from-3x). | derived |
| `options.emitReconnectTimeout` | How long ( ms ) one emit attempt waits for the reconnect while the connection is down. `0`: no limit. | `60000` |
| `options.receiptTimeout` | How long ( ms ) to wait for the broker RECEIPT of a publish, retry or dead letter. | `5000` |
| `options.emitRetries` | Publish retries ( exponential backoff ) before an emit rejects. | `3` |
| `reconnectDelay` | Base delay ( ms ) of the reconnect after a dropped connection: the first attempt starts at once, unless the connection had lived less than `reconnectDelay`: then the loop waits one backoff first. Attempt n+1 waits `reconnectDelay * 2^(n-1)` ±50 % jitter. `0` turns reconnect off. | `5000` |
| `options.maxReconnectDelay` | Upper bound ( ms ) of the wait between two reconnect attempts; a value below `reconnectDelay` is raised to `reconnectDelay`. | `60000` |

Retries: a failure is decided by `@spinajs/queue`'s `decideDelivery()`. A failed job is retried `RetryCount` times (set on the job), or, when the job has none, `routing.<Job>.maxRetries` times, then moved to its dead-letter channel; a failed event is dropped unless its route says `onEventFailure: 'retry'`.

```js
queue: {
  default: 'events',
  connections: [
    { service: 'StompQueueClient', name: 'render-jobs', host: 'ws://broker:61614/ws',
      defaultQueueChannel: '/queue/render', options: { prefetch: 4 } },
    { service: 'StompQueueClient', name: 'events', host: 'ws://broker:61614/ws',
      defaultTopicChannel: '/topic/events' },
  ],
  routing: { RenderJob: { connection: 'render-jobs', channel: '/queue/render', deadLetterChannel: '/queue/render.dlq', maxRetries: 1 } },
}
```

Several message types may share one channel: each consumer only runs its own type.

## Tests

```bash
npm test                      # unit, no broker
npm run test:integration      # needs: docker compose --profile test up -d activemq ( repo root )
```

The integration suite skips itself when no broker answers ( set `QUEUE_IT_REQUIRE_BROKER=1` to fail instead )
and stops / restarts the broker container.
