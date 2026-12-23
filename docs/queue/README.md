# `@spinajs/queue`

Message queue abstraction for SpinaJS: typed events and jobs, a `QueueService` that emits and consumes them through pluggable transports (`QueueClient`), config-driven routing, and job tracking in the `queue_jobs` table with retries, progress, deduplication and retention.

It does **not** talk to a broker by itself. It ships `BlackHoleQueueClient`, which drops every message, and `MemoryQueueClient` for tests (`@spinajs/queue/testing`); install a transport package for a real broker. Emitting does **not** touch the database: the consumer writes the job row.

## Install

```sh
npm install @spinajs/queue
```

Pick a transport:

| Package | Transport class | Broker |
| --- | --- | --- |
| [`@spinajs/queue-stomp-transport`](../queue-stomp-transport/README.md) | `StompQueueClient` | ActiveMQ, RabbitMQ (STOMP) |
| [`@spinajs/queue-amqp-transport`](../queue-amqp-transport/README.md) | `AmqpQueueClient` | RabbitMQ (AMQP 0-9-1) |
| [`@spinajs/queue-sqs-transport`](../queue-sqs-transport/README.md) | `SqsQueueClient` | Amazon SQS |

## Features

| Feature | What it does |
| --- | --- |
| [Events and jobs](01-events-and-jobs.md) | `QueueEvent`, `QueueJob`, `@Event()`, `@Job()`, `emit()`, `ev()`, `consume()`, `stopConsuming()`, message options and custom message classes |
| [Connections and routing](02-connections-and-routing.md) | `queue.default`, `queue.connections`, `queue.routing`: which connection and channel a message uses, dead-letter channels |
| [Job tracking](03-job-tracking.md) | `JobModel` and `queue_jobs`: statuses, retries, `onFailed()`, progress throttling, deduplication, initiator ownership, query scopes, migrations; what happens on a crash, a restart and a duplicate |
| [Transports](04-transports.md) | `QueueClient`: what a transport must guarantee, `BlackHoleQueueClient`, writing your own transport and proving it with the shared cases |
| [Credential providers](05-credential-providers.md) | `IQueueCredentialsProvider`: broker credentials fetched before each connect, selected by `credentialProvider` |
| [Message hooks](06-message-hooks.md) | `QueueMessageHook`: code that runs before every emit and around every handler |
| [Tracking hooks](07-tracking-hooks.md) | `QueueTrackingHook`: code that wraps every read and write of the job table |
| [Job retention](08-job-retention.md) | `JobRetentionService`: periodic purge of old job rows, selected by `queue.retention.service` |
| [Queue service](09-queue-service.md) | `QueueService` and `DefaultQueueService`: replacing or extending the emit and consume pipeline |
| [Transactional outbox](10-outbox.md) | `queue.outbox`: `emit()` writes the message in the business transaction and a relay publishes it after the commit; off by default |
| [Delivery contract](11-delivery-contract.md) | `decideDelivery()`: the one retry, dead-letter and drop rule every transport executes; routing `backoff`, `onEventFailure` and `groupBy`; `NonRetryableError` and the crash rule |
| [Event deduplication](12-event-deduplication.md) | `queue.deduplicateEvents`: a named subscription handles an event once per `MessageId` through `@spinajs/idempotency`; `RedeliverLater` for an in-flight duplicate; off by default |
| [Message ids and headers](13-message-ids-and-headers.md) | `MessageId`, `Headers`, `QueueHeaders`: how each transport carries them; `MemoryQueueClient` and the transport conformance suite in `@spinajs/queue/testing` |
| [Outbox table and classes](14-outbox-table-and-classes.md) | The `queue_outbox` schema and migration, `OutboxRelay`, `OutboxWriter`, `OutboxStore`, `deleteOutboxMessages()`: for running, testing or administering the outbox by hand |

## Recipes

Step-by-step guides for common tasks, from background jobs with progress to retries, the outbox and tests without a broker: [queue recipes](recipes/README.md).

## Quick start

Define a job, consume it in a worker, emit it from the app. With the shipped config every message goes to `BlackHoleQueueClient`; route it to a real transport in `queue.connections` (see [Connections and routing](02-connections-and-routing.md)).

```ts sample
import { DI } from '@spinajs/di';
import { Job, JobProgressCallback, QueueJob, QueueService } from '@spinajs/queue';

@Job()
export class GenerateInvoicePdf extends QueueJob {
  public InvoiceId: number;

  public async execute(progress: JobProgressCallback) {
    await progress(50, { phase: 'rendering' });
    return { file: `invoices/${this.InvoiceId}.pdf` };
  }
}

// worker process
export async function startWorker() {
  const queue = await DI.resolve(QueueService);
  await queue.consume(GenerateInvoicePdf);
}

// web process: returns the JobId to poll the job's status with
export async function requestInvoicePdf(invoiceId: number): Promise<string | undefined> {
  return GenerateInvoicePdf.emit({ InvoiceId: invoiceId, RetryCount: 2 });
}
```

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): `queue.*` config, and `@AutoinjectService`, which builds the transports from `queue.connections`; see [Config-selected services](../configuration/08-config-selected-services.md).
- [`@spinajs/di`](../di/README.md): every extension point here is a DI registration.
- [`@spinajs/orm`](../orm/README.md): `JobModel` and the `queue_jobs` migrations run on the `queue` connection.
- [`@spinajs/queue-http-progress`](../queue-http-progress/README.md): an HTTP route that reads a job's `queue_jobs` row.
- [`@spinajs/authz-queue`](../authz-queue/README.md): a `QueueMessageHook` that runs handlers as the emitting principal; its `/jobs` subpath adds a `QueueTrackingHook` and guards `JobModel`.
- [`@spinajs/scheduler`](../scheduler/README.md): runs a job on a cron schedule. [`@spinajs/workflow`](../workflow/README.md): a process of several steps that survives a restart.
- [`@spinajs/durable`](../durable/README.md): `NonRetryableError`, the clock and the row lease the outbox relay uses.
- [`@spinajs/email`](../email/README.md), [`@spinajs/http-lazy-file-uploader`](../http-lazy-file-uploader/README.md): packages that ship jobs and events.
