# `@spinajs/queue`

Sends typed events and background jobs through a message broker, and handles them in workers. Configuration chooses the broker and the channel of each message. A database row holds the status, progress, result and attempts of each job.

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

### Using the queue

| Feature | What it does |
| --- | --- |
| [Events and jobs](01-events-and-jobs.md) | Write event and job classes, emit them, and handle them in a worker |
| [Connections and routing](02-connections-and-routing.md) | Choose the broker, the channel and the dead-letter channel of each message in config |
| [Job tracking](03-job-tracking.md) | Read the status, progress, result and attempts of a job; needs a database |
| [Job retention](08-job-retention.md) | Delete old job rows on a timer; off by default, needs `queue.retention.maxAge` |

### Delivery

| Feature | What it does |
| --- | --- |
| [Delivery contract](11-delivery-contract.md) | Set how a failure is retried, dead-lettered or dropped; SQS needs `retryMode: 'transport'` |
| [Event deduplication](12-event-deduplication.md) | Skip repeated events per `subscriptionId`; off by default, needs `@spinajs/idempotency` |
| [Message ids and headers](13-message-ids-and-headers.md) | Follow a message across retries and brokers, and send metadata with it |
| [Transactional outbox](10-outbox.md) | Send a message only when your database transaction commits; off by default |
| [Outbox table and classes](14-outbox-table-and-classes.md) | Read and repair outbox rows, or drive the relay in a test or its own process |

### Extending

| Feature | What it does |
| --- | --- |
| [Transports](04-transports.md) | Write a transport for another broker, or extend a shipped one |
| [Credential providers](05-credential-providers.md) | Write a provider that hands out the broker login at each connect; STOMP only |
| [Message hooks](06-message-hooks.md) | Add your own code before every emit and around every handler |
| [Tracking hooks](07-tracking-hooks.md) | Add your own code around the queue's queries on its job table |
| [Queue service](09-queue-service.md) | Write your own emit and consume steps, for example to route by tenant |
| [Recipes](recipes/README.md) | Step-by-step guides, from a job with progress to retries, the outbox and tests |

## Quick start

Define a job, consume it in a worker, emit it from the app. With the shipped config every message goes to `BlackHoleQueueClient`; route it to a real transport in `queue.connections` (see [Connections and routing](02-connections-and-routing.md)). The worker stores job rows on the ORM connection `queue`: name one, or point `db.Aliases.queue` at another connection ([Job tracking](03-job-tracking.md#configuration)) and apply the queue migrations (`npx spinajs migrate-up`).

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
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
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(GenerateInvoicePdf);
}

// web process: returns the JobId to poll the job's status with
export async function requestInvoicePdf(invoiceId: number): Promise<string | undefined> {
  return GenerateInvoicePdf.emit({ InvoiceId: invoiceId, RetryCount: 2 });
}
```

## Not in this package

It does not talk to a broker by itself: install a transport package. It ships only `BlackHoleQueueClient`, which drops every message, and `MemoryQueueClient` for tests (`@spinajs/queue/testing`). Emitting a job writes no job row: the consumer writes it on the first delivery.

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): `queue.*` config, and `@AutoinjectService`, which builds the transports from `queue.connections`; see [Config-selected services](../configuration/08-config-selected-services.md).
- [`@spinajs/di`](../di/README.md): every extension point here is a DI registration.
- [`@spinajs/orm`](../orm/README.md): `JobModel` and the `queue_jobs` migrations run on the `queue` connection.
- [`@spinajs/queue-http-progress`](../queue-http-progress/README.md): an HTTP route that reads a job's `queue_jobs` row.
- [`@spinajs/authz-queue`](../authz-queue/README.md): a `QueueMessageHook` that runs handlers as the emitting principal; its `/jobs` subpath adds a `QueueTrackingHook` and guards `JobModel`.
- [`@spinajs/scheduler`](../scheduler/README.md): runs a job on a cron schedule. [`@spinajs/workflow`](../workflow/README.md): a process of several steps that survives a restart.
- [`@spinajs/durable`](../durable/README.md): `NonRetryableError`, the clock and the row lease the outbox relay uses.
- [`@spinajs/email`](../email/README.md), [`@spinajs/http-lazy-file-uploader`](../http-lazy-file-uploader/README.md): packages that ship jobs and events.
