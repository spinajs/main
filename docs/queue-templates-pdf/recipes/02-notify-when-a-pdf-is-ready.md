# Tell the user when a PDF is ready or has failed

Polling the job row works for a page that stays open. For an email, a push message or a "your export is ready" badge, the app needs to hear about the finished PDF. Replace `RenderPdfJob` with a subclass that emits a queue event after the upload and another after the last failed attempt; any service subscribes to them.

## When to use

- The user leaves the page and should get a message when the document is ready.
- Support or operations must hear about renders that failed for good, not about each retry.
- Several services react to a finished PDF: one mails it, one marks the invoice as issued.

## What you need

- Everything from [Render a PDF in a background job and hand out the file](01-render-a-pdf-in-a-background-job.md).
- A connection with a `defaultTopicChannel`, or a route for the two events in `queue.routing`; see [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md#what-you-need).

## Steps

1. Define two events: `PdfRendered` with the job id and the output, `PdfRenderFailed` with the reason. `@Event({ durable: true })` keeps the events a listener missed while it was down.
2. Subclass `RenderPdfJob` with `@Job()`. Override `execute()`: call `super.execute(progress)`, which returns the `IRenderOutput` after the upload, then emit `PdfRendered`.
3. Override `onFailed(err, ctx)` and emit `PdfRenderFailed` only when `ctx.isFinal` is `true`, the attempt that marked the job `dead`.
4. Register the subclass as `RenderPdfJob` before `consume()`. `scheduleRenderPdf()` keeps working unchanged: its messages are named `RenderPdfJob`, and the consumer now builds your class for them.
5. In the service that notifies users, consume both events with a handler and a stable subscription id.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Event, IJobFailureContext, Job, JobProgressCallback, QueueEvent, QueueService } from '@spinajs/queue';
import { IRenderOutput, RenderPdfJob, scheduleRenderPdf } from '@spinajs/queue-templates-pdf';

@Event({ durable: true })
export class PdfRendered extends QueueEvent {
  public JobId: string;
  public Provider: string;
  public Path: string;
}

@Event({ durable: true })
export class PdfRenderFailed extends QueueEvent {
  public JobId: string;
  public Path: string;
  public Reason: string;
  public Attempts: number;
}

@Job()
export class NotifyingRenderPdfJob extends RenderPdfJob {
  public async execute(progress: JobProgressCallback): Promise<unknown> {
    const output = (await super.execute(progress)) as IRenderOutput;

    // a job that is delivered again repeats this event under the same id
    await PdfRendered.emit({ MessageId: `pdf-rendered:${this.JobId}`, JobId: this.JobId, Provider: output.provider, Path: output.path });
    return output;
  }

  public async onFailed(err: unknown, ctx: IJobFailureContext): Promise<void> {
    if (!ctx.isFinal) {
      return;
    }

    await PdfRenderFailed.emit({
      JobId: ctx.jobId,
      Path: this.output.path,
      Reason: err instanceof Error ? err.message : String(err),
      Attempts: ctx.attempt,
    });
  }
}

// consumer process
export async function startPdfConsumer(): Promise<void> {
  DI.register(NotifyingRenderPdfJob).as(RenderPdfJob);

  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(RenderPdfJob);
}

// web process
export async function requestStatementPdf(customerId: number, month: string): Promise<string | undefined> {
  return RenderPdfJob.emit({
    input: 'templates/statements/statement.pug',
    template: true,
    model: { customerId, month },
    output: { provider: 'documents', path: `statements/${customerId}/${month}.pdf` },
    assetBasePath: 'templates/statements',
    RetryCount: 2,
  });
}

export async function requestReceiptPdf(orderNo: string, html: string): Promise<string | undefined> {
  return scheduleRenderPdf({ input: html, output: { provider: 'documents', path: `receipts/${orderNo}.pdf` } });
}

// notification service
export async function startPdfNotifications(notify: (jobId: string, text: string) => Promise<void>): Promise<void> {
  const queue = await DI.resolve(QueueService);

  await queue.consume<PdfRendered>(PdfRendered, (event) => notify(event.JobId, `Your document ${event.Path} is ready.`), 'pdf-ready-notifications');
  await queue.consume<PdfRenderFailed>(
    PdfRenderFailed,
    (event) => notify(event.JobId, `We could not create ${event.Path} after ${event.Attempts} attempts.`),
    'pdf-failed-notifications',
  );
}
```

The notification service finds the user by the `JobId` it stored with the statement or the order when it scheduled the render.

## How it works

```mermaid
sequenceDiagram
  participant Q as QueueService (consumer)
  participant J as NotifyingRenderPdfJob
  participant W as render-worker
  participant N as Notification service
  Q->>J: DI.resolve(RenderPdfJob), hydrate, execute(progress)
  J->>W: super.execute() forks and supervises
  alt render and upload succeed
    W-->>J: done with { provider, path }
    J->>N: PdfRendered
    J-->>Q: resolve(output)
    Q->>Q: row Status success
  else render fails
    W-->>J: error, crash or timeout
    J-->>Q: reject(Error)
    Q->>Q: row Status retrying or dead
    Q->>J: onFailed(err, ctx)
    J->>N: PdfRenderFailed, only when ctx.isFinal
  end
```

- `consume(RenderPdfJob)` resolves `RenderPdfJob` from DI on every delivery, so the class registered under that token runs, a new object each time. See [Extending `RenderPdfJob`](../05-extending-render-pdf-job.md).
- `super.execute()` resolves only after the worker uploaded the file, so `PdfRendered` never announces a missing PDF.
- The queue calls `onFailed()` after each failed attempt, once the row is updated. `ctx.isFinal` is `true` when the attempt limit is reached or the error is not retryable. An error thrown inside `onFailed()` is logged and never replaces the render error.
- Events are broadcast: each subscription id gets every event. See [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md).

## Variations

- **Send a download link.** In the handler, call `getFs(event.Provider).signedUrl(event.Path, { until })` on a provider that signs URLs, eg. `fsS3` with a signer. `fsNative` throws `MethodNotImplemented`. See [Share a file with a time-limited link](../../fs/recipes/07-signed-links.md).
- **Notify only for some documents.** Give the subclass its own name instead of replacing `RenderPdfJob`: keep `@Job()`, call `queue.consume(NotifyingRenderPdfJob)` and emit with `NotifyingRenderPdfJob.emit(payload)`. Plain `scheduleRenderPdf()` renders stay silent. See [Run a second job type beside the default](../05-extending-render-pdf-job.md#run-a-second-job-type-beside-the-default).
- **Update your own record instead of emitting.** Inject a service with `@Autoinject()` and mark the invoice as issued after `super.execute()`; see [Mark an invoice ready when its PDF is uploaded](../05-extending-render-pdf-job.md#mark-an-invoice-ready-when-its-pdf-is-uploaded).
- **Handle each event once.** Brokers deliver at least once. Turn on `queue.deduplicateEvents` so a named subscription runs its handler once per `MessageId`. It needs the `MessageId` the sample sets: without one, each `emit()` creates a new id, and a job that runs again after its emit notifies the user twice. See [Handle each event once](../../queue/recipes/06-handle-each-event-once.md).

## Pitfalls

- **The event can arrive before the row says `success`.** The queue writes `Status` and `Result` after `execute()` returns. A listener that reads the row at once can still see `executing`; use the event's fields.
- **A failed emit fails the render.** When `PdfRendered.emit()` throws, the job is retried and renders the PDF again to the same path. Retries need `RetryCount`, as in `requestStatementPdf()`, or `maxRetries` in the routing; `scheduleRenderPdf()` sends none.
- **A recurring render notifies only once.** Every run of a `cron` or `period` job has the same `JobId`, so each `PdfRendered` gets the same `MessageId`, and `queue.deduplicateEvents` and the outbox drop the later ones. For such a job leave `MessageId` out of the emit.
- **Register before `consume()`.** A registration made later takes effect from the next delivery.
- **Keep secrets out of the event.** The payload travels through the broker and its logs. Send the provider and path; build a signed link in the listener, close to the user.

## See also

- [Extending `RenderPdfJob`](../05-extending-render-pdf-job.md)
- [Job supervision](../02-job-supervision.md)
- [Render a PDF in a background job and hand out the file](01-render-a-pdf-in-a-background-job.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
