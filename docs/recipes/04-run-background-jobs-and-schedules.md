# Run background jobs and scheduled work reliably

Take slow work out of requests, run nightly work exactly once across replicas, and make sure a message is neither lost when the database commits nor handled twice when the broker redelivers it. `@spinajs/queue` carries jobs and events, its outbox ties them to your transaction, `@spinajs/idempotency` remembers which events a consumer handled, and `@spinajs/scheduler` decides when timed work runs.

## When to use

- A request starts work that takes seconds or minutes (an invoice PDF, an export, a call to a slow API), and the user should get an answer at once and see progress later.
- A write and the messages about it must succeed or fail together: no "order placed" event for an order that rolled back.
- Several services react to one event, each exactly once.
- Work runs on a timetable and the app runs on more than one replica.

## What you need

- Packages: `@spinajs/queue`, a transport such as [`@spinajs/queue-stomp-transport`](../queue-stomp-transport/README.md), `@spinajs/idempotency`, `@spinajs/scheduler`, `@spinajs/orm` with a driver
- A broker both the web process and the workers reach.
- The migrations of these packages applied: `npx spinajs migrate-up` creates `queue_jobs`, `queue_outbox`, `__idempotency` and the scheduler tables.

## Steps

1. Configure the broker, the outbox, event deduplication and the schedules directory:

```ts
// src/config/jobs.ts
import { join } from 'node:path';

export default {
  system: { dirs: { schedules: [join(process.cwd(), 'lib', 'schedules')] } },
  db: { DefaultConnection: 'main', Aliases: { queue: 'main', idempotency: 'main' } },
  queue: {
    default: 'broker',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'ws://activemq.internal:61614/ws',
        defaultQueueChannel: '/queue/jobs',
        // deduplicated subscriptions need a consumer queue to come back to
        defaultTopicChannel: '/topic/VirtualTopic.events',
        defaultQueueDeadLetterChannel: '/queue/jobs.dlq',
        options: { virtualTopics: true },
      },
    ],
    // messages emitted inside a transaction commit with it
    outbox: { enabled: true, connections: ['main'] },
    // a named subscription handles each MessageId once
    deduplicateEvents: true,
    deduplicateTtl: '7d',
  },
};
```

2. Declare the messages. A job is work one worker does and whose status is tracked; an event is a fact every subscriber hears.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { Event, Job, JobProgressCallback, QueueEvent, QueueJob } from '@spinajs/queue';

@Injectable()
export class InvoiceRenderer {
  public async render(orderId: number): Promise<string> {
    return `invoices/${orderId}.pdf`;
  }
}

@Job()
export class RenderInvoice extends QueueJob {
  @Autoinject()
  protected Renderer: InvoiceRenderer;

  public OrderId: number;

  public async execute(progress: JobProgressCallback) {
    await progress(20, { phase: 'rendering', message: `order ${this.OrderId}` });
    const file = await this.Renderer.render(this.OrderId);
    // stored as the job's Result
    return { file };
  }
}

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
  public CustomerId: number;
}
```

3. Emit inside the transaction of the write. With the outbox on, both messages are rows of the same transaction; a relay publishes them after the commit, and a rollback drops them.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Event, Job, JobModel, JOB_TERMINAL_STATUSES, QueueEvent, QueueJob } from '@spinajs/queue';

@Connection('main')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public TotalCents: number;
}

@Job()
export class RenderInvoice extends QueueJob {
  public OrderId: number;

  public async execute() {
    return { file: `invoices/${this.OrderId}.pdf` };
  }
}

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
  public CustomerId: number;
}

export async function placeOrder(customerId: number, totalCents: number) {
  return Order.transaction(async () => {
    const order = await Order.create({ CustomerId: customerId, TotalCents: totalCents });

    // the same order always carries the same MessageId, so a repeated emit is a duplicate
    await OrderPlaced.emit({ OrderId: order.Id, CustomerId: customerId, MessageId: `order-placed:${order.Id}` });
    const invoiceJobId = await RenderInvoice.emit({ OrderId: order.Id, RetryCount: 3 });

    return { orderId: order.Id, invoiceJobId };
  });
}

/** Backs GET /orders/:id/invoice-status: the web process reads the job row by id. */
export async function invoiceStatus(jobId: string) {
  const job = await JobModel.query().byJobId(jobId).first();
  if (!job) {
    return { status: 'queued' as const };
  }
  return {
    status: job.Status,
    done: JOB_TERMINAL_STATUSES.includes(job.Status),
    progress: job.Progress,
    result: job.Status === 'success' ? job.Result : undefined,
  };
}
```

4. Run the workers. A worker consumes the job; each service that reacts to the event consumes it under its own subscription id, so each handles every order once.

```ts sample
import '@spinajs/idempotency';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Event, Job, QueueEvent, QueueJob, QueueService } from '@spinajs/queue';

@Job()
export class RenderInvoice extends QueueJob {
  public OrderId: number;

  public async execute() {
    return { file: `invoices/${this.OrderId}.pdf` };
  }
}

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
  public CustomerId: number;
}

export async function startWorkers(addPoints: (customerId: number) => Promise<void>, notifyWarehouse: (orderId: number) => Promise<void>) {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);

  await queue.consume(RenderInvoice);
  await queue.consume<OrderPlaced>(OrderPlaced, (event) => addPoints(event.CustomerId), 'loyalty');
  await queue.consume<OrderPlaced>(OrderPlaced, (event) => notifyWarehouse(event.OrderId), 'warehouse');
}
```

5. Add the timed work. Put the schedule in a file under `system.dirs.schedules`, and resolve `Scheduler` at boot in every replica that may run it; one replica claims each occurrence.

```ts sample
import { DI } from '@spinajs/di';
import { RunContext, Schedule, ScheduledTask, Scheduler } from '@spinajs/scheduler';

async function expiredCarts(): Promise<number[]> {
  return [17, 18];
}

async function releaseCart(cartId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error(`cart ${cartId}: run cancelled`);
}

// schedules/release-carts.ts
@Schedule('release-abandoned-carts', { cron: '30 2 * * *', timezone: 'Europe/Warsaw', overlap: 'skip', misfire: 'run-once' })
export class ReleaseAbandonedCarts extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const carts = await ctx.step('find carts', () => expiredCarts());

    await ctx.step('release', async (step) => {
      for (const [i, cartId] of carts.entries()) {
        step.progress({ done: i, total: carts.length });
        await releaseCart(cartId, ctx.signal);
      }
    });

    return { released: carts.length };
  }
}

export async function startScheduler(): Promise<Scheduler> {
  return DI.resolve(Scheduler);
}
```

6. Watch both from a shell:

```sh
npx spinajs scheduler:runs release-abandoned-carts --limit 5
npx spinajs scheduler:run:show <run id>
```

## How it works

```mermaid
sequenceDiagram
  participant Web as Web process
  participant DB as Database
  participant Relay as Outbox relay
  participant Broker
  participant W as Workers
  Web->>DB: BEGIN, insert order, outbox rows, COMMIT
  Relay->>DB: read committed outbox rows
  Relay->>Broker: publish OrderPlaced, RenderInvoice
  Broker->>W: RenderInvoice to one worker
  W->>DB: queue_jobs row, progress, Result
  Broker->>W: OrderPlaced to loyalty and warehouse
  W->>DB: claim MessageId per subscription in __idempotency
  Web->>DB: JobModel byJobId(jobId)
```

- `emit()` inside `Order.transaction()` writes the message into `queue_outbox` on the same connection. The relay of every process that resolved `QueueService` publishes committed rows right after the commit and on a timer, at least once. See [Emit with your transaction](../queue/recipes/05-emit-with-your-transaction.md).
- A worker builds each job through DI, records `created`, `executing`, then `success`, `retrying` or `dead` in `queue_jobs`, and the transport retries a failed attempt with backoff. See [Run a background job and track its progress](../queue/recipes/01-run-a-background-job.md) and [Retry failed jobs](../queue/recipes/03-retry-and-dead-letter.md).
- With `deduplicateEvents`, each delivery to a named subscription claims `MessageId` in the namespace `queue:<subscription>`; a repeat is acked without running the handler. See [Handle each event once](../queue/recipes/06-handle-each-event-once.md).
- The scheduler keeps its schedules and runs in the database. Each occurrence is claimed by one replica under a lease, each `ctx.step()` is recorded, and a run cut off by a crash is resumed or retried by the schedule's policy. See [Run a recurring job once across replicas](../scheduler/recipes/01-run-a-recurring-job.md).

## Variations

- **Timed work on dedicated workers.** `@Schedule('nightly-export', { cron: '0 3 * * *', emit: ExportJob })` emits one queue job per occurrence with a job id derived from the occurrence, and the run mirrors the job's status; see [Hand each occurrence to a queue worker](../scheduler/recipes/06-emit-to-the-queue.md).
- **Run a schedule now.** An operator or a route starts a run with parameters; see [Run on demand](../scheduler/recipes/03-run-on-demand.md).
- **Per-tenant jobs.** A job emitted inside a tenant runs in that tenant; see [Carry the tenant into queue jobs and scheduled runs](../tenancy/recipes/05-carry-the-tenant-into-jobs.md).
- **Job status over HTTP.** [`@spinajs/queue-http-progress`](../queue-http-progress/README.md) mounts `GET jobs/v1/:jobId/status` over the same row, with an authorization check.
- **Long, multi-step processes with waits and signals.** Use [`@spinajs/workflow`](../workflow/README.md): journaled steps, timers and sagas on the app's database.
- **Tests without a broker.** `MemoryQueueClient` runs jobs in process; see [Test jobs and events without a broker](../queue/recipes/08-test-without-a-broker.md).

## Pitfalls

- **The default connection drops everything.** Until `queue.connections` names a transport, `queue.default` is a black hole and `emit()` still resolves.
- **A job row appears only when a worker takes the job.** Show "queued" while `byJobId()` finds nothing.
- **At least once means twice sometimes.** The relay and the broker may deliver a message again. Give events a `MessageId` built from business data and consume them with a subscription id; make job side effects safe to repeat.
- **Deduplication needs redelivery.** `queue.deduplicateEvents` accepts SQS, and STOMP only with `options.virtualTopics` and topics named `/topic/VirtualTopic.*`; see [Event deduplication](../queue/12-event-deduplication.md).
- **No nested transactions in parallel.** Do not run `Promise.all` over writes that each open a transaction inside the caller's transaction: savepoints of one connection interleave.
- **Do not retry inside `execute()`.** Throw: the attempt is recorded and the transport retries with backoff.

## See also

- [queue recipes](../queue/recipes/README.md)
- [scheduler recipes](../scheduler/recipes/README.md)
- [`@spinajs/idempotency`](../idempotency/README.md)
- [Send templated emails from a background job](06-send-templated-emails-from-jobs.md)
