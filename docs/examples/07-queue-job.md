# Queue job

A job emitted from a route and run once by a worker, with its progress and result stored. Packages: `@spinajs/queue`, `@spinajs/http`, `@spinajs/orm`, `@spinajs/configuration`.

## The code

```ts sample title="src/jobs/generate-invoice-pdf.ts"
import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';

@Job()
export class GenerateInvoicePdf extends QueueJob {
  public InvoiceId: number;

  public async execute(progress: JobProgressCallback) {
    await progress(50, { phase: 'render', message: `invoice ${this.InvoiceId}` });
    return { file: `invoices/${this.InvoiceId}.pdf` };
  }
}
```

```ts sample title="src/controllers/invoices.ts"
import { BaseController, BasePath, Ok, Param, Post, Public } from '@spinajs/http';
import { GenerateInvoicePdf } from '../jobs/generate-invoice-pdf.js';

@BasePath('invoices')
@Public('demo: no authentication configured')
export class InvoicesController extends BaseController {
  @Post(':id/pdf')
  public async pdf(@Param() id: number) {
    const jobId = await GenerateInvoicePdf.emit({ InvoiceId: id });
    return new Ok({ jobId });
  }
}
```

The worker process consumes the job:

```ts sample title="src/worker.ts"
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { QueueService } from '@spinajs/queue';
import { GenerateInvoicePdf } from './jobs/generate-invoice-pdf.js';

for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
  await bootstrapper.bootstrap();
}
await DI.resolve(Configuration);
await DI.resolve(Orm);
const queue = await DI.resolve(QueueService);
await queue.consume(GenerateInvoicePdf);
```

```ts sample title="src/config/queue.ts"
export default {
  queue: {
    default: 'in-process',
    connections: [{ service: 'InProcessQueueClient', name: 'in-process', defaultQueueChannel: 'jobs', defaultTopicChannel: 'events' }],
  },
};
```

The worker writes job rows through the ORM: run `npx spinajs migrate-up` once to apply the migrations `@spinajs/queue` ships. `InProcessQueueClient` delivers only inside one process: in development, call the worker code from the web app's entry. A worker in its own process needs a broker transport in `queue.connections`: `AmqpQueueClient` (RabbitMQ), `SqsQueueClient` or `StompQueueClient`.

## What happens

1. `GenerateInvoicePdf.emit({ InvoiceId: id })` builds the message, sets a new `JobId` and sends it to the connection `queue.routing` names for `GenerateInvoicePdf`, else to `queue.default`. It returns the `JobId`; the route answers with it, so the client can ask for the job's status later.
2. In the worker, `queue.consume(GenerateInvoicePdf)` subscribes on that connection. For each delivery it builds the job with `DI.resolve()`, so `@Autoinject` properties work, and copies the message values onto it.
3. Before `execute()` the consumer writes the job's row in `queue_jobs` (status `executing`); `progress(50, …)` updates it; the return value is stored as `Result` with status `success`.
4. When `execute()` throws, the attempt count goes up and the transport retries the message until `RetryCount` is used up; the row then says `dead`.

## Next

- [Events and jobs](../queue/01-events-and-jobs.md): events, `onFailed`, emit options.
- [Job tracking](../queue/03-job-tracking.md): the `queue_jobs` row, progress throttling, reading a job's status.
- [Transports](../queue/04-transports.md): brokers and writing your own.
- [Scheduled task](08-scheduled-task.md): run work on a timetable instead of on demand.
