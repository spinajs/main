# Render documents in background jobs

A statement, a report or an export rendered outside an HTTP request has three needs: the right language, progress a user can watch, and errors that are safe to log even when the model carries a secret. `IRenderOptions` covers the last two, and an explicit language covers the first.

## When to use

- A job, a scheduler task or a queue consumer renders PDFs, images or spreadsheets.
- A UI shows "rendering, 40 %" while a long PDF is built.
- The model holds a token or a signed link that must not end up in logs when a render fails.

## What you need

- Packages: `@spinajs/templates`, an engine that writes files, eg. [`@spinajs/templates-pdf`](../../templates-pdf/README.md) (needs a Chromium Puppeteer can launch), and `@spinajs/log`.
- A `.pug` template next to the `.pdf` name, eg. `views/statements/statement.pug` for `views/statements/statement.pdf`.

## Steps

1. Pass the user's language explicitly. A job has no request, so without it engines fall back to `intl.defaultLocale`.
2. Pass `onProgress` to store each snapshot where the UI reads it: a job row, a cache entry, a socket message. Keep the listener short and handle its own failures.
3. Pass `redact` with every secret in the model: the raw token and each URL that contains it.
4. Create the output folder with `ensureParentDir()` before rendering.

```ts sample
import '@spinajs/templates-pdf';
import { Autoinject, DI } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { ensureParentDir, IRenderProgress, Templates } from '@spinajs/templates';

interface IStatementJob {
  id: string;
  customerName: string;
  language: string;
  downloadToken: string;
}

class StatementRenderer {
  @Autoinject(Templates)
  protected Templates: Templates;

  @Logger('statements')
  protected Log: Log;

  // stand-in for a job table the UI polls
  public readonly Progress = new Map<string, IRenderProgress>();

  public async render(job: IStatementJob): Promise<string> {
    const output = `./out/statements/${job.id}.pdf`;
    const downloadUrl = `https://app.example.com/statements/${job.id}?token=${job.downloadToken}`;

    ensureParentDir(output);

    try {
      await this.Templates.renderToFile('./views/statements/statement.pdf', { customerName: job.customerName, downloadUrl }, output, job.language, {
        onProgress: (p) => {
          this.Progress.set(job.id, p);
        },
        redact: [job.downloadToken, downloadUrl],
      });
    } catch (err) {
      // the message has every form of the token replaced by [redacted]
      this.Log.error(err as Error, `Statement ${job.id} failed`);
      throw err;
    }

    return output;
  }
}

async function main() {
  const statements = await DI.resolve(StatementRenderer);
  const job = { id: 'st-2026-11-0042', customerName: 'Alice Smith', language: 'pl', downloadToken: 'k3J9xQ2v' };

  await statements.render(job);
  const last = statements.Progress.get(job.id);
  console.log(last?.phase, last?.percent, `${last?.elapsedMs} ms`);
}

void main();
```

## How it works

```mermaid
sequenceDiagram
  participant Job as StatementRenderer
  participant T as Templates
  participant Pdf as PdfRenderer
  participant Pug as PugRenderer
  Job->>T: renderToFile(statement.pdf, model, output, 'pl', options)
  T->>Pdf: renderToFile(...) inside the template.render span
  Pdf-->>Job: onProgress(starting, preparing)
  Pdf->>Pug: render statement.pug with the model
  Pdf-->>Job: onProgress(loading)
  Pdf->>Pdf: page.pdf() into output
  Pdf-->>Job: onProgress(rendering, done)
  T-->>Job: resolves, or rejects with a redacted error
```

- The PDF engine reports `starting`, `preparing`, `loading`, `rendering`, then `done` or `failed`, with a weighted `percent`, resource counters and `elapsedMs`. It calls the listener without awaiting it and swallows its errors, so a slow or broken listener cannot stall the render. See [Render progress](../04-render-progress.md).
- On a failure, `Templates` builds a new `Error` with each `redact` value and its URI-encoded form replaced by `[redacted]`. That error is what the perf span, the log sink and your `catch` see. A successful render is not changed. See [Secret redaction](../05-secret-redaction.md).
- The language goes to the engine untouched. Compiled engines use it for translation helpers, and fall back to the request language, then `intl.defaultLocale`.

## Variations

- **Run it in a queue worker.** [`@spinajs/queue-templates-pdf`](../../queue-templates-pdf/README.md) schedules the render with `scheduleRenderPdf()`, runs Chromium in a forked process, uploads the PDF to an `@spinajs/fs` provider and writes progress to the job row. See [Scheduling render jobs](../../queue-templates-pdf/01-scheduling-render-jobs.md).
- **Progress from inside the page.** A page script that draws charts can log `__spinajs_progress__:{"task":"charts","done":2,"total":5}`; the counts appear in `tasks` of the snapshot. See [Page-reported tasks](../04-render-progress.md#page-reported-tasks).
- **A progress line in a terminal or CI log.** `onProgress: cliProgressReporter()` rewrites one line on a TTY and prints one line per phase otherwise. Create one reporter per render.
- **A command that renders and fails the build.** Combine `loadJsonModel()`, `cliProgressReporter()` and `ensureParentDir()` in your own `CliCommand`. See [Your own render command](../09-cli-command-and-helpers.md#your-own-render-command).
- **Other file formats** take the same options: Excel with [`@spinajs/templates-xlsx`](../../templates-xlsx/README.md), screenshots with [`@spinajs/templates-image`](../../templates-image/README.md), CSV with [`@spinajs/templates-csv`](../../templates-csv/README.md). Only the browser-based engines report progress.

## Pitfalls

- **Text engines never call `onProgress`.** Handlebars, pug, mjml, csv and xlsx ignore it; do not wait for a `done` snapshot from them.
- **A rejected listener fails silently.** An `async` listener whose update fails is swallowed by the renderer, and the stored progress stops changing. Catch inside the listener.
- **Redaction only covers the four `Templates` methods.** A renderer called directly, eg. through `getRendererFor('.pdf')`, rethrows the original error.
- **The redacted error is a plain `Error`.** `instanceof IOFail` and other class checks fail on it, and its stack trace starts at the redaction point. Keep the original name from `err.name`.
- **Other encodings are not stripped.** Base64 or HTML-escaped forms of a secret stay in the message; add them to `redact` yourself.
- **The output folder is not always created.** Call `ensureParentDir()` before `renderToFile()`.

## See also

- [Render progress](../04-render-progress.md)
- [Secret redaction](../05-secret-redaction.md)
- [Rendering PDFs](../../templates-pdf/01-rendering-pdfs.md)
- [Render a template to a string or a file](01-render-a-template.md)
