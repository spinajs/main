# Render a PDF in a background job and hand out the file

A request asks for an invoice PDF and returns at once with a job id. A consumer process renders the template in a forked worker, uploads the PDF to a file provider and records the result on the job row. The app reads the row by id and opens the file from the provider when the job is done.

## When to use

- A PDF takes seconds to render and must not hold up an HTTP request or the API process.
- The file belongs in storage (a local folder, S3), not in the response of the request that asked for it.
- A user waits for the document and should see its progress.

## What you need

- Packages: `@spinajs/queue-templates-pdf`, `@spinajs/queue` with a transport and the `queue_jobs` table (see [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md#what-you-need)), `@spinajs/fs`.
- A Chromium that Puppeteer can launch; see [`@spinajs/templates-pdf`](../../templates-pdf/README.md).
- An `fs` section with `fs.defaultProvider` and the provider the PDFs go to. The worker reads the same config files as the app:

```ts title="config/pdf.ts"
export default {
  fs: {
    defaultProvider: 'documents',
    providers: [{ service: 'fsNative', name: 'documents', basePath: './var/documents' }],
  },
  templates: {
    pdf: { args: { headless: true } },
  },
  queue: {
    routing: { RenderPdfJob: { channel: '/queue/pdf' } },
  },
};
```

## Steps

1. Write the template, with its images in the same folder. The shipped worker compiles `.pug` templates only.

```pug title="templates/invoices/invoice.pug"
//- With templates/invoices/logo.png next to it
html
  body
    img(src="logo.png")
    h1 Invoice #{invoiceNo}
    p #{customer}: #{total} EUR
```

2. In the consumer process, call `QueueService.consume(RenderPdfJob)` once at startup.
3. In the web process, call `scheduleRenderPdf()` with the template, the model, the output provider and path, and `assetBasePath` set to the template folder so `logo.png` resolves. Store the returned `JobId` with the invoice.
4. Read the job row with `JobModel.query().byJobId(jobId).first()`. While it runs, `Phase` and `Message` say what the worker is doing.
5. When `Status` is `success`, `Result` holds the `IRenderOutput` (`{ provider, path }`). Open the file with `getFs(provider).readStream(path)`.

```ts sample
import { DI } from '@spinajs/di';
import { getFs } from '@spinajs/fs';
import { JobModel, QueueService } from '@spinajs/queue';
import { IRenderOutput, RenderPdfJob, scheduleRenderPdf } from '@spinajs/queue-templates-pdf';

// consumer process
export async function startPdfConsumer(): Promise<void> {
  const queue = await DI.resolve(QueueService);
  await queue.consume(RenderPdfJob);
}

// web process
export async function requestInvoicePdf(invoiceNo: string, customer: string, total: number): Promise<string | undefined> {
  return scheduleRenderPdf({
    input: 'templates/invoices/invoice.pug',
    template: true,
    model: { invoiceNo, customer, total },
    lang: 'en',
    output: { provider: 'documents', path: `invoices/${invoiceNo}.pdf` },
    assetBasePath: 'templates/invoices',
    pdfOptions: { format: 'A4', printBackground: true },
    timeoutMs: 60_000,
  });
}

export async function invoicePdfStatus(jobId: string) {
  const job = await JobModel.query().byJobId(jobId).first();
  if (!job) {
    return { status: 'queued' as const };
  }

  return {
    status: job.Status,
    progress: job.Progress,
    phase: job.Phase,
    message: job.Message,
    error: job.Status === 'dead' ? job.LastError : undefined,
  };
}

export async function openInvoicePdf(jobId: string): Promise<NodeJS.ReadableStream | undefined> {
  const job = await JobModel.query().byJobId(jobId).first();
  if (job?.Status !== 'success') {
    return undefined;
  }

  const output = job.Result as IRenderOutput;
  return getFs(output.provider).readStream(output.path);
}
```

## How it works

```mermaid
sequenceDiagram
  participant Web as Web process
  participant Job as RenderPdfJob (consumer)
  participant W as render-worker (child)
  participant Fs as fs provider documents
  participant DB as queue_jobs
  Web->>Job: scheduleRenderPdf(payload) returns JobId
  Job->>DB: row created, then executing
  Job->>W: fork(), send(IRenderRequest)
  W->>W: Templates.render(invoice.pug) to HTML
  W->>W: PdfRenderer renders to an OS temp file
  W-->>Job: progress(percent, phase, message)
  Job-->>DB: Progress, Phase, Message
  W->>Fs: upload(temp file, invoices/1042.pdf)
  W-->>Job: done with { provider, path }
  Job->>DB: Status success, Result
  Web->>DB: byJobId(jobId)
  Web->>Fs: readStream(invoices/1042.pdf)
```

- `scheduleRenderPdf()` emits a `RenderPdfJob` message and returns its `JobId`. The consumer creates the row on first receipt. See [Scheduling render jobs](../01-scheduling-render-jobs.md).
- `RenderPdfJob` forks one worker per render, relays its progress and kills it after `timeoutMs`. See [Job supervision](../02-job-supervision.md).
- The worker loads the app's configuration, creates every provider in `fs.providers`, renders into the OS temp directory and uploads the file to `output.provider`. See [Render worker](../03-render-worker.md).
- Progress moves through `starting`, `preparing`, `loading`, `rendering` and `done`. See [Progress reporting](../04-progress-reporting.md).

## Variations

- **Retry failed renders.** `scheduleRenderPdf()` sends no `RetryCount`, so the first failure is final unless the routing sets `maxRetries`: `RenderPdfJob: { channel: '/queue/pdf', maxRetries: 2 }`. For one call, use `RenderPdfJob.emit({ ...payload, RetryCount: 2 })`; it returns the `JobId` too.
- **Render later or on a schedule.** Pass `{ delay }` as the second argument of `scheduleRenderPdf()` on a transport that supports it. For a recurring document, enqueue a new job per run; see [Render a monthly statement](../01-scheduling-render-jobs.md#render-a-monthly-statement-for-every-customer-at-0600-on-the-1st).
- **Raw HTML instead of a template.** Leave `template` out and pass the HTML string as `input`. Set `assetBasePath` when the HTML has relative URLs.
- **Serve the status over HTTP.** [`@spinajs/queue-http-progress`](../../queue-http-progress/README.md) mounts `GET jobs/v1/:jobId/status` over the same row, with a `job:read` check.
- **Write to S3.** The shipped worker loads only `fsNative` and `fsTemp`. Fork your own worker that imports `@spinajs/fs-s3`; see [Custom worker entry](../06-custom-worker-entry.md).
- **A real progress bar for script-built pages.** Log `__spinajs_progress__:{"task":"charts","done":3,"total":12}` from the page; see [Report progress from the page](../04-progress-reporting.md#report-progress-from-the-page).
- **Render without a queue.** A maintenance script can call `renderPdfToProvider()` directly; see [Render worker](../03-render-worker.md#render-a-pdf-from-a-maintenance-script-without-the-queue).

## Pitfalls

- **No `fs.defaultProvider`, no render.** The worker's `fsService` throws `fs default provider is not set`, and the job goes to `dead` with that text in `LastError`. Set it even when every job names its own provider.
- **Every provider in `fs.providers` must load in the worker.** An `fsS3` entry fails the shipped worker with `Type fsS3 not registered`, even for jobs that write to `documents`.
- **Relative paths resolve against the working directory.** A relative `basePath` or `assetBasePath` points into the folder the consumer was started in; the worker inherits it. Start the consumer from the app root.
- **No `assetBasePath`, no images.** It defaults to the OS temp directory, so `logo.png` is not found, the image is blank and the page can read that directory. Always set it.
- **`progress` 100 is not "ready".** The renderer reports `done` before the upload. Wait for `Status` `success`.
- **One path, one document.** The upload overwrites an existing file. Put a unique key (the invoice number, a date) into `output.path`.
- **No output folder to create.** Unlike `Templates.renderToFile()` in [templates recipe 05](../../templates/recipes/05-render-in-background-jobs.md), the worker writes to the OS temp directory, and `fsNative` creates the missing folders of `output.path` on upload.

## See also

- [Scheduling render jobs](../01-scheduling-render-jobs.md)
- [Render worker](../03-render-worker.md)
- [Tell the user when a PDF is ready or has failed](02-notify-when-a-pdf-is-ready.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md)
