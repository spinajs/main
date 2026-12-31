# `@spinajs/queue-templates-pdf`

A queue job, `RenderPdfJob`, that renders a PDF from a template or raw HTML and uploads it to an `@spinajs/fs` provider. Chromium runs in a forked worker process, so a crash or hang there never takes the queue consumer down. The job row shows the progress.

## Install

```sh
npm install @spinajs/queue-templates-pdf
```

It needs a configured queue (a transport and the `queue_jobs` table, see [`@spinajs/queue`](../queue/README.md)), an `fs` section with at least one provider (see [`@spinajs/fs`](../fs/README.md)) and a Chromium that Puppeteer can launch (see [`@spinajs/templates-pdf`](../templates-pdf/README.md)).

## Features

| Feature | What it does |
| --- | --- |
| [Scheduling render jobs](01-scheduling-render-jobs.md) | Queue a render now, or later where the broker supports delays; set retries |
| [Job supervision](02-job-supervision.md) | See how a job runs its worker, enforces the timeout and reports a failure |
| [Render worker](03-render-worker.md) | Configure the worker process, or run the same render from your own script |
| [Progress reporting](04-progress-reporting.md) | Show percent, phase and message of a render; report exact progress from the page |
| [Extending `RenderPdfJob`](05-extending-render-pdf-job.md) | Write a subclass to add request defaults, alert on failures or inject services |
| [Custom worker entry](06-custom-worker-entry.md) | Write your own worker script to load more fs providers and template engines |
| [Worker services](07-worker-services.md) | Replace the PDF renderer, an engine, a provider or the configuration in your own worker |
| [Recipes](recipes/README.md) | Step-by-step guides: a PDF rendered into storage, a message when it is ready |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { RenderPdfJob, scheduleRenderPdf } from '@spinajs/queue-templates-pdf';

// In the consumer process: execute RenderPdfJob messages.
async function startPdfConsumer(): Promise<void> {
  const queue = await DI.resolve(QueueService);
  await queue.consume(RenderPdfJob);
}

// Anywhere in the app: enqueue a render and keep the id for the status endpoint.
async function issueInvoicePdf(invoiceNo: string, total: number): Promise<string | undefined> {
  return scheduleRenderPdf({
    input: 'templates/invoices/invoice.pug',
    template: true,
    model: { invoiceNo, total },
    lang: 'en',
    output: { provider: 'documents', path: `invoices/${invoiceNo}.pdf` },
    assetBasePath: 'templates/invoices',
    pdfOptions: { format: 'A4', printBackground: true },
  });
}
```

## Not in this package

It does not configure a queue or a file provider: it uses the ones of your app's configuration. The shipped worker compiles only `.pug` templates; other engines need a [custom worker entry](06-custom-worker-entry.md). It does not expose HTTP routes; [`@spinajs/queue-http-progress`](../queue-http-progress/README.md) serves the job status.

## Extension points at a glance

| Extension point | DI token and lifetime | Default | Page |
| --- | --- | --- | --- |
| The job class | `RenderPdfJob`, resolved by `QueueService.consume()` per delivery; `@NewInstance()` | `RenderPdfJob` | [Extending `RenderPdfJob`](05-extending-render-pdf-job.md) |
| Worker process | `RenderPdfJob.spawnWorker()` (protected) | `fork()` of the shipped `render-worker.js` | [Custom worker entry](06-custom-worker-entry.md) |
| Worker request | `RenderPdfJob.buildRequest()` (protected) | the job's payload fields | [Extending `RenderPdfJob`](05-extending-render-pdf-job.md#add-defaults-to-every-request) |
| Render core | `renderPdfToProvider()` (function) | used by the shipped worker | [Render worker](03-render-worker.md) |
| PDF renderer | `PdfRenderer`, `PerInstanceCheck` per `pdfOptions`, resolved in the worker | `PdfRenderer` (`@spinajs/templates-pdf`) | [Worker services](07-worker-services.md#pdfrenderer-custom-implementation) |
| Output provider | `'__file_provider__'` factory, by `output.provider` name | providers from `fs.providers` | [Worker services](07-worker-services.md#output-provider-any-fs-backend) |
| Template engine | `TemplateRenderer`, chosen by file extension | Pug (`@spinajs/templates-pug`) | [Worker services](07-worker-services.md#template-engines-beyond-pug) |
| Worker configuration | `Configuration`, singleton | `FrameworkConfiguration`, or an inline `config` from the payload | [Worker services](07-worker-services.md#worker-configuration) |
| Page-driven progress | console lines `__spinajs_progress__:{...}` from the page | resource counting | [Progress reporting](04-progress-reporting.md#report-progress-from-the-page) |

## Related packages

- [`@spinajs/queue`](../queue/README.md): `QueueJob`, `QueueService.consume()`, the job row and its progress throttling.
- [`@spinajs/queue-http-progress`](../queue-http-progress/README.md): `GET jobs/v1/:jobId/status`, the read side of the progress this job writes.
- [`@spinajs/templates-pdf`](../templates-pdf/README.md): `PdfRenderer`, the `templates.pdf` config the worker reads.
- [`@spinajs/templates-puppeteer`](../templates-puppeteer/README.md): the render pipeline, phases and the in-page progress protocol.
- [`@spinajs/templates`](../templates/README.md): `Templates.render()`, which compiles the template in template mode.
- [`@spinajs/fs`](../fs/README.md): the output providers the PDF is uploaded to.
- [`@spinajs/configuration`](../configuration/README.md): how the worker loads its configuration.
