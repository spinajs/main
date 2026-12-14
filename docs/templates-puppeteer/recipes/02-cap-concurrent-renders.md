# Share one Chromium and cap concurrent renders

A month-end run renders 2 000 invoices. Calling `renderHtmlToFile()` for all of them at once opens 2 000 tabs in one Chromium and 2 000 asset servers, and the process runs out of memory. This recipe keeps one renderer, so one browser, and lets at most four pages render at a time; the other calls wait their turn.

## When to use

- A batch job, a queue consumer or an HTTP endpoint starts many renders at once.
- Chromium's memory grows with load until a tab or the container crashes.
- Several code paths render PDFs in one process and must share one limit.

## What you need

- Packages: `@spinajs/templates-pdf`, `@spinajs/templates-puppeteer`, `@spinajs/util`, `@spinajs/di`, `@spinajs/configuration`
- A Chromium the renderer can launch; see [Run the PDF renderer in a Docker container](01-run-in-a-container.md)

## Steps

1. Build one concurrency limiter for the process with `concurrencyLimiterStrategy()` from `@spinajs/util`, and a pipeline around it.
2. Subclass `PdfRenderer` and wrap `renderContentToFile()`, the protected method that both `renderToFile()` and `renderHtmlToFile()` call, in that pipeline.
3. Replace the shipped `PdfRenderer` with the subclass before anything resolves `Templates` or `PdfRenderer`.
4. Resolve the renderer once, start all renders, and dispose it at the end.

```ts sample
import { Page } from 'puppeteer';
import { mkdir } from 'fs/promises';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { RenderProgressCallback, TemplateRenderer } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { ResiliencePipelineBuilder, concurrencyLimiterStrategy } from '@spinajs/util';

// one limit for every PdfRenderer instance in the process, whatever its PDF options
export const pdfRenderSlots = concurrencyLimiterStrategy<void>({ PermitLimit: 4, QueueLimit: Infinity });
const pdfRenderPipeline = new ResiliencePipelineBuilder<void>().addStrategy(pdfRenderSlots).build();

@Injectable(TemplateRenderer)
@PerInstanceCheck()
export class BoundedPdfRenderer extends PdfRenderer {
  protected async renderContentToFile(
    filePath: string,
    opts: { assetBasePath?: string; onProgress?: RenderProgressCallback },
    prepare: (page: Page, httpPort: number, markLoading: () => void) => Promise<void>,
  ): Promise<void> {
    return pdfRenderPipeline.execute(() => super.renderContentToFile(filePath, opts, prepare));
  }
}

DI.unregister(PdfRenderer);
DI.register(BoundedPdfRenderer).as(PdfRenderer);

interface IInvoice {
  number: string;
  customer: string;
  total: number;
}

async function renderMonthEndInvoices(invoices: IInvoice[]): Promise<void> {
  await DI.resolve(Configuration);
  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', printBackground: true }]);
  await mkdir('out/invoices', { recursive: true });

  try {
    await Promise.all(
      invoices.map((invoice) =>
        renderer.renderHtmlToFile(
          `<link rel="stylesheet" href="invoice.css"><h1>Invoice ${invoice.number}</h1><p>${invoice.customer}: ${invoice.total} EUR</p>`,
          `out/invoices/${invoice.number.replaceAll('/', '-')}.pdf`,
          { assetBasePath: 'templates/invoice' },
        ),
      ),
    );

    console.log(`${pdfRenderSlots.stats.runs} rendered, at most ${pdfRenderSlots.stats.peak} at once`);
    // 2000 rendered, at most 4 at once
  } finally {
    await renderer.dispose();
  }
}

const invoices = Array.from({ length: 2000 }, (_, i) => ({ number: `2026/11/${String(i + 1).padStart(4, '0')}`, customer: `Customer ${i + 1}`, total: 100 + i }));

void renderMonthEndInvoices(invoices);
```

`Templates.renderToFile('templates/invoice.pdf', ...)` goes through the same limit: the `.pdf` renderer in the `Templates` list is now `BoundedPdfRenderer`.

## How it works

```mermaid
sequenceDiagram
  participant Job as renderMonthEndInvoices
  participant R as BoundedPdfRenderer
  participant L as pdfRenderSlots
  participant B as BrowserPool
  participant P as Page
  Job->>R: renderHtmlToFile() x 2000
  R->>L: execute() for each call
  L-->>R: 4 calls run, 1996 wait in the queue
  R->>B: acquire() returns the one pooled Chromium
  R->>P: newPage(), setContent(), pdf(), close()
  R->>L: release, next queued call starts
```

- One renderer instance owns one `BrowserPool`, so one Chromium. `BrowserPool.acquire()` launches it once; concurrent first calls share that launch. See [Browser pool](../04-browser-pool.md).
- The package itself does not limit pages: every render opens its own page and its own [asset server](../05-local-asset-server.md) on the shared browser. The limiter is what caps them.
- `renderContentToFile()` starts the progress reporter, the asset server, the page and the render watchdog. A call that waits for a slot has none of them yet: it holds no memory in Chromium, its `renderTimeout` has not started, and its `onProgress` listener sees `starting` only when the slot is free.
- The limiter hands a freed slot to the first waiting call. A render that fails still frees its slot, and the error reaches its caller.
- `pdfRenderSlots.stats` reads live counters: `active`, `queued`, `peak` and `runs`. Export them as metrics to see how long the queue gets.

See [Concurrency limiter](../../util/07-resilience-pipeline.md#concurrency-limiter) for the limiter options.

## Variations

- **Shed load instead of queueing.** With a finite `QueueLimit`, a call that finds the queue full is rejected at once with `RateLimiterRejectedException` from `@spinajs/util`. In an HTTP endpoint, map it to a 503 so the client retries later.

  ```ts
  export const pdfRenderSlots = concurrencyLimiterStrategy<void>({ PermitLimit: 4, QueueLimit: 50 });
  ```

- **One limit per browser.** Build the pipeline in the instance (a private field) instead of at module level. Each `PdfRenderer` option set then gets its own Chromium and its own limit.
- **Screenshots under the same limit.** Subclass `ImageRenderer` the same way and run it through the same `pdfRenderPipeline`, so PDFs and images together never exceed four pages.
- **Rendering in a queue worker.** [`@spinajs/queue-templates-pdf`](../../queue-templates-pdf/README.md) schedules PDF renders as queue jobs and runs Chromium in a forked process, for renders that must survive a restart or leave the web process.

## Pitfalls

- **A renderer resolved per call launches a Chromium per call.** Resolve it once and reuse it; see the antipattern in [Rendering to files](../01-rendering-to-files.md#patterns-and-antipatterns).
- **Each PDF option set is a separate renderer with its own Chromium.** `DI.resolve(PdfRenderer, [{ format: 'A4' }])` and `[{ format: 'A5' }]` launch two browsers. The module-level limit caps their pages together, not their number. Keep the set of option objects small.
- **Register the subclass before the first resolve.** Once `Templates` or `PdfRenderer` has been resolved, the cached shipped renderer keeps rendering without the limit.
- **Queue time has no timeout.** `renderTimeout` starts when a call gets its slot. With `QueueLimit: Infinity` a caller can wait as long as the queue is; use a finite `QueueLimit` when callers have a deadline.
- **`dispose()` closes the browser under running renders.** Dispose after `Promise.all` settles, as in the sample, not between renders.

## See also

- [Browser pool](../04-browser-pool.md)
- [Custom Puppeteer renderers](../03-custom-renderers.md)
- [Rendering PDFs](../../templates-pdf/01-rendering-pdfs.md)
- [Process many items without overloading a dependency](../../util/recipes/03-bounded-concurrency.md)
- [Run the PDF renderer in a Docker container](01-run-in-a-container.md)
