# Run a background job and track its progress

Move slow work (a report, a PDF, an import) out of the request: the web process emits a job and gets a `JobId` back at once, a worker runs it, and the job's status, progress and result land in the `queue_jobs` table, where you read them by that id.

## When to use

- A request would take seconds or minutes: rendering, exports, imports, calls to slow APIs.
- The user should see progress ("rendering, 60%") and fetch the result later.
- The work must survive a crash of the web process and be retried on failure.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/orm` with a driver, and a transport such as [`@spinajs/queue-stomp-transport`](../../queue-stomp-transport/README.md), imported once at startup.
- A `queue` ORM connection, or an alias that points `queue` at your database, with the queue migrations applied (`npx spinajs migrate-up`). See [Job tracking](../03-job-tracking.md#configuration).
- A connection in `queue.connections`. Without one, the shipped default sends every message to `BlackHoleQueueClient`, which drops it.

```ts title="config/queue.ts"
export default {
  db: { Aliases: { queue: 'main' } },
  queue: {
    default: 'broker',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'ws://activemq.internal:61614/ws',
        defaultQueueChannel: '/queue/jobs',
        defaultTopicChannel: '/topic/events',
        defaultQueueDeadLetterChannel: '/queue/jobs.dlq',
      },
    ],
    routing: { MonthlyReportJob: { channel: '/queue/reports' } },
  },
};
```

## Steps

1. Define the job: a class that extends `QueueJob`, marked `@Job()`. Its public fields are the payload. Inject the services it needs with `@Autoinject()`: the worker builds every delivery through DI.
2. Do the work in `execute(progress)`. Call `progress(percent, { phase, message })` as you go. The return value is stored as the job's `Result`.
3. In the worker process, call `QueueService.consume(MonthlyReportJob)` once at startup.
4. In the web process, call the static `MonthlyReportJob.emit(values)`. It returns the `JobId`. `RetryCount` in the values sets how many times a failed run is retried.
5. Read the job's row with `JobModel.query().byJobId(jobId).first()`. No row yet means no worker has picked the job up.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Job, JobModel, JobProgressCallback, JOB_TERMINAL_STATUSES, QueueJob, QueueService } from '@spinajs/queue';

@Injectable()
export class ReportRenderer {
  public async loadRows(month: string): Promise<string[]> {
    return [`${month}: 1240 orders`];
  }

  public async renderPdf(month: string, rows: string[]): Promise<string> {
    return `reports/${month}-${rows.length}.pdf`;
  }
}

@Job()
export class MonthlyReportJob extends QueueJob {
  @Autoinject()
  protected Renderer: ReportRenderer;

  public Month: string;

  public async execute(progress: JobProgressCallback) {
    await progress(10, { phase: 'loading', message: `Reading orders of ${this.Month}` });
    const rows = await this.Renderer.loadRows(this.Month);

    await progress(60, { phase: 'rendering' });
    const file = await this.Renderer.renderPdf(this.Month, rows);

    return { file, rows: rows.length };
  }
}

// worker process
export async function startReportWorker() {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(MonthlyReportJob);
}

// web process
export async function requestReport(month: string): Promise<string | undefined> {
  return MonthlyReportJob.emit({ Month: month, RetryCount: 2 });
}

export async function reportStatus(jobId: string) {
  const job = await JobModel.query().byJobId(jobId).first();
  if (!job) {
    return { status: 'queued' as const };
  }

  return {
    status: job.Status,
    done: JOB_TERMINAL_STATUSES.includes(job.Status),
    progress: job.Progress,
    phase: job.Phase,
    message: job.Message,
    attempt: `${job.Attempt}/${job.MaxAttempts}`,
    result: job.Status === 'success' ? job.Result : undefined,
    error: job.Status === 'dead' ? job.LastError : undefined,
  };
}
```

## How it works

```mermaid
sequenceDiagram
  participant Web as Web process
  participant Broker
  participant Worker as Worker process
  participant Db as queue_jobs
  Web->>Broker: MonthlyReportJob.emit() returns JobId
  Broker->>Worker: delivery
  Worker->>Db: insert row, status created
  Worker->>Db: status executing
  Worker->>Worker: execute(progress)
  Worker->>Db: progress, phase, message
  Worker->>Db: status success, Result
  Web->>Db: JobModel.query().byJobId(jobId)
```

- `emit()` writes no job row. It sets `JobId` (a UUID) and hands the message to the transport.
- The worker builds a fresh `MonthlyReportJob` with `DI.resolve()`, copies the message onto it, and owns the row: `created`, `executing`, then `success`, `retrying` or `dead`.
- Progress writes are throttled: a call with a `phase` or `message` is always saved, a bare percentage only after it rose by `queue.progress.minDelta` (5) or after `queue.progress.minInterval` (1000 ms).
- A redelivery of a job that already finished is skipped (`queue.deduplicate`, on by default).

Full flow and the table schema: [Job tracking](../03-job-tracking.md). Emit and consume in detail: [Events and jobs](../01-events-and-jobs.md).

## Variations

- **Serve the status over HTTP.** [`@spinajs/queue-http-progress`](../../queue-http-progress/README.md) mounts `GET jobs/v1/:jobId/status` over the same row, with an authorization check.
- **Run it later.** `MonthlyReportJob.emit({ Month: month, ScheduleDelay: 60 * 60 * 1000 })` asks the broker to hold the job for an hour. Only transports that support scheduling honour it; check your transport's page.
- **Emit a job once per business key.** Pass your own `JobId` (at most 36 characters, the column width). A second emit with the same id shares the row and is skipped once the first one finished.
- **Revive rich fields.** The payload travels as JSON. Override `hydrate(payload)`, call `super.hydrate(payload)`, then turn ISO strings back into `DateTime`; see [Message class: custom implementation](../01-events-and-jobs.md#message-class-custom-implementation).
- **Delete old rows.** Nothing deletes `queue_jobs` rows unless you turn on [Job retention](../08-job-retention.md): `queue.retention: { service: 'DefaultJobRetentionService', enabled: true, maxAge: 7 * 24 * 60 * 60 * 1000 }`.

## Pitfalls

- **A missing row is not an error.** The row appears only when a worker receives the job. Show "queued" until then.
- **Emits vanish with the default config.** `queue.default` is `black-hole` until you configure a connection, and `emit()` still resolves.
- **`RetryCount` goes into `values`.** The second argument of `emit(values, options)` takes only persistence, priority and scheduling (`IMessageOptions`).
- **`Result` is stored as JSON.** Return a file path or an id, not a buffer or a large document.
- **Do not retry inside `execute()`.** Throw instead: the failed attempt is recorded and the transport retries with backoff; see [Retry failed jobs](03-retry-and-dead-letter.md).

## See also

- [Events and jobs](../01-events-and-jobs.md)
- [Job tracking](../03-job-tracking.md)
- [Job retention](../08-job-retention.md)
- [Retry failed jobs and dead-letter the rest](03-retry-and-dead-letter.md)
- [Test jobs and events without a broker](08-test-without-a-broker.md)
