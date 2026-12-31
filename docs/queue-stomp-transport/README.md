# `@spinajs/queue-stomp-transport`

The STOMP-over-WebSocket transport for `@spinajs/queue`. `StompQueueClient` publishes jobs and events to a STOMP broker such as ActiveMQ, waits for a broker receipt on every publish, consumes with per-message acks, reconnects on its own, retries failed jobs and dead-letters the rest.

It does **not** run handlers, track jobs or hydrate message classes: `QueueService` from `@spinajs/queue` does that and calls this transport. It does **not** create queues or topics on the broker. Durable subscriptions, prefetch and scheduled delivery use ActiveMQ headers (`activemq.subscriptionName`, `activemq.prefetchSize`, `AMQ_SCHEDULED_*`); on other brokers those features depend on the broker honouring them. It speaks plain WebSocket through `ws`, not SockJS.

## Install

```sh
npm install @spinajs/queue-stomp-transport
```

## Features

| Feature | What it does |
| --- | --- |
| [STOMP connection](01-stomp-connection.md) | Connection config, how `service: 'StompQueueClient'` selects the client, the first connect at boot, heartbeats, reconnect, readiness, raw `stompjs` options, dispose |
| [Publishing messages](02-publishing-messages.md) | `emit()`: routing to channels, STOMP headers and ActiveMQ scheduling, broker receipts, the publish retry pipeline, waiting while disconnected |
| [Consuming, retries and dead letters](03-consuming-retries-and-dead-letters.md) | `subscribe()` and `unsubscribe()`, acks and prefetch, durable subscriptions, replay after reconnect, job retries with backoff, dead-letter routing |
| [Credential providers](04-credential-providers.md) | `credentialProvider`: a named DI service asked for `login` and `passcode` before every connect, for rotating secrets and tokens |
| [Client id](05-client-id.md) | How the STOMP `client-id` is built, how to change it, and what to do with durable topic subscriptions before an upgrade from 3.x |
| [Extending the STOMP client](06-extending-the-stomp-client.md) | DI registration under `QueueClient`, subclassing `StompQueueClient`, every protected hook, selecting the subclass per connection |

## Recipes

Step-by-step guides for common tasks, from connecting over WebSocket with TLS to riding out broker restarts and per-subscriber event retries: [queue-stomp-transport recipes](recipes/README.md).

## Quick start

Import the package once so `StompQueueClient` registers itself, add a connection with `service: 'StompQueueClient'`, then emit and consume through `QueueService`.

```ts sample
import '@spinajs/queue-stomp-transport';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Job, QueueJob, QueueService } from '@spinajs/queue';

@Job()
export class GenerateInvoice extends QueueJob {
  public OrderId: string;

  public async execute() {
    console.log(`Rendering invoice for order ${this.OrderId}`);
    return { file: `invoices/${this.OrderId}.pdf` };
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'activemq',
    routing: {
      GenerateInvoice: { channel: '/queue/invoices', deadLetterChannel: '/queue/invoices.dlq' },
    },
    connections: [
      {
        service: 'StompQueueClient',
        name: 'activemq',
        host: 'ws://activemq.internal:61614/ws',
        login: 'shop',
        password: process.env.ACTIVEMQ_PASSWORD,
        defaultQueueChannel: '/queue/default',
        defaultTopicChannel: '/topic/default',
      },
    ],
  },
};

// worker process
export async function startInvoiceWorker() {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(GenerateInvoice);
}

// web process
export async function requestInvoice(orderId: string) {
  return GenerateInvoice.emit({ OrderId: orderId, RetryCount: 3 });
}
```

## Running the package tests

`npm test` runs the unit suites (`test/*.test.ts`) without a broker, against a fake `stompjs` client. `npm run test:integration` runs `test/integration` against ActiveMQ Classic 6.1 with a WebSocket connector on `ws://127.0.0.1:61614/ws` (override with `QUEUE_IT_STOMP_URL`); it skips itself when no broker answers, unless `QUEUE_IT_REQUIRE_BROKER=1`. Broker setup, replicas and ops notes: [`ACTIVEMQ.md`](../../packages/queue-stomp-transport/ACTIVEMQ.md).

```sh
docker compose --profile test up -d activemq   # from the repo root
npm test
npm run test:integration
```

## Related packages

- [`@spinajs/queue`](../queue/README.md): `QueueService`, `QueueClient`, `QueueEvent`, `QueueJob`, the `queue.*` configuration and job tracking this transport plugs into.
- [`@spinajs/queue-amqp-transport`](../queue-amqp-transport/README.md): the AMQP 0-9-1 (RabbitMQ) transport with the same `QueueClient` contract.
- [`@spinajs/queue-sqs-transport`](../queue-sqs-transport/README.md): the Amazon SQS transport.
- [`@spinajs/di`](../di/README.md): the container `StompQueueClient` is registered in; `@PerInstanceCheck()`.
- [`@spinajs/configuration`](../configuration/README.md): `@AutoinjectService`, which builds one client per `queue.connections` entry.
- [`@spinajs/util`](../util/README.md): `ResiliencePipelineBuilder`, the retry strategy around each publish.
