# Send templated emails from a background job

After an order is placed, a queue job renders the invoice as a PDF from a template, stores it, and mails it to the customer in their language with an HTML body from a second template. The request that placed the order does not wait for Chromium or SMTP, a failed send is retried by the queue, and development and staging never mail real customers.

## When to use

- A mail carries a document that takes time to build: an invoice, a statement, a report.
- An SMTP outage must delay mail, not fail requests.
- The same code must send to customers in production and to a test inbox everywhere else.

## What you need

- Packages: `@spinajs/queue` and a transport, `@spinajs/email`, `@spinajs/email-smtp-transport`, `@spinajs/templates`, `@spinajs/templates-pdf` (it installs a Chromium through Puppeteer), `@spinajs/fs`
- The queue setup of [Run background jobs and scheduled work reliably](04-run-background-jobs-and-schedules.md).
- Two templates: `views/invoices/invoice.pug` for the PDF (the engine reads the `.pug` file next to the `.pdf` name) and `invoice.mjml` for the mail body.

## Steps

1. Configure the file providers, the SMTP connection and the queue route of the job:

```ts
// src/config/mail.ts
export default {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'email-templates', basePath: './templates/email' },
    ],
  },
  email: {
    defaultConnection: 'main',
    connections: [
      {
        name: 'main',
        service: 'EmailSenderSmtp',
        host: 'smtp.acme.com',
        port: 587,
        user: 'billing@acme.com',
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'Acme Billing <billing@acme.com>' },
      },
    ],
  },
  queue: {
    routing: { SendInvoiceMail: { connection: 'broker' } },
  },
};
```

```ts
// src/config/mail.staging.ts: every mail of the connection goes to the QA inbox
export default {
  email: {
    connections: [
      {
        name: 'main',
        service: 'EmailSenderSmtp',
        host: 'smtp.acme.com',
        port: 587,
        user: 'staging@acme.com',
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'Acme Staging <staging@acme.com>' },
        redirectTo: ['qa-inbox@acme.com'],
      },
    ],
  },
};
```

2. Write the mail body. Importing `@spinajs/email` registers the MJML renderer: handlebars fills `{{values}}` from the model, MJML turns the result into HTML.

```html
<!-- templates/email/invoice.mjml -->
<mjml>
  <mj-body>
    <mj-section>
      <mj-column>
        <mj-text>Hello {{CustomerName}},</mj-text>
        <mj-text>invoice {{InvoiceNo}} for {{Total}} is attached.</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
```

3. Write the job. It renders the PDF to a local temp file, moves it into the `documents` provider, and sends the mail with the stored file attached. Any thrown error fails the attempt, and the queue runs the job again.

```ts sample
import '@spinajs/email-smtp-transport';
import '@spinajs/templates-pdf';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Autoinject } from '@spinajs/di';
import { EmailService } from '@spinajs/email';
import { FileSystem, fs } from '@spinajs/fs';
import { Log, Logger } from '@spinajs/log';
import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';
import { Templates } from '@spinajs/templates';

@Job()
export class SendInvoiceMail extends QueueJob {
  @Autoinject(Templates)
  protected Templates: Templates;

  @Autoinject(EmailService)
  protected Emails: EmailService;

  @FileSystem('documents')
  protected Documents: fs;

  @Logger('billing.invoices')
  protected Log: Log;

  public InvoiceNo: string;
  public CustomerName: string;
  public CustomerEmail: string;
  public Total: string;
  /** A job has no request: the language travels with it. */
  public Language: string;

  public async execute(progress: JobProgressCallback) {
    const model = { InvoiceNo: this.InvoiceNo, CustomerName: this.CustomerName, Total: this.Total };
    const local = join(tmpdir(), `${this.InvoiceNo}.pdf`);
    const stored = `invoices/${this.InvoiceNo}.pdf`;

    await progress(10, { phase: 'rendering' });
    await this.Templates.renderToFile('./views/invoices/invoice.pdf', model, local, this.Language);
    await this.Documents.upload(local, stored);

    await progress(70, { phase: 'sending' });
    await this.Emails.send({
      connection: 'main',
      to: [this.CustomerEmail],
      subject: `Invoice ${this.InvoiceNo}`,
      template: 'invoice.mjml',
      model,
      lang: this.Language,
      tag: 'billing',
      emailId: `invoice-${this.InvoiceNo}`,
      attachements: [{ name: `${this.InvoiceNo}.pdf`, path: stored, provider: 'documents' }],
    });

    this.Log.info({ invoiceNo: this.InvoiceNo }, 'invoice ${invoiceNo} mailed');
    return { file: stored };
  }
}

/** Called where the order is placed, inside its transaction when the outbox is on. */
export async function mailInvoice(invoiceNo: string, customer: { name: string; email: string; language: string }, total: string) {
  return SendInvoiceMail.emit({
    InvoiceNo: invoiceNo,
    CustomerName: customer.name,
    CustomerEmail: customer.email,
    Total: total,
    Language: customer.language,
    RetryCount: 5,
  });
}
```

4. Consume the job in the worker process, next to the other jobs:

```ts
// the worker entry, with SendInvoiceMail imported
const queue = await DI.resolve(QueueService);
await queue.consume(SendInvoiceMail);
```

## How it works

```mermaid
sequenceDiagram
  participant Web as Web process
  participant Q as Queue
  participant J as SendInvoiceMail worker
  participant T as Templates and PdfRenderer
  participant F as documents provider
  participant E as EmailService
  Web->>Q: SendInvoiceMail.emit()
  Q->>J: delivery
  J->>T: renderToFile(invoice.pdf, model, lang)
  T-->>J: local PDF
  J->>F: upload to invoices/INV-104.pdf
  J->>E: send(template invoice.mjml, attachment)
  E->>F: read the attachment
  E-->>J: SMTP accepted, EmailSent event
  Note over J,Q: a throw fails the attempt, the queue retries
```

- `Templates.renderToFile()` picks the engine by the output extension: `PdfRenderer` compiles `invoice.pug` with the model and prints it in Chromium. The language is passed explicitly because a job has no request to read it from. See [Render documents in background jobs](../templates/recipes/05-render-in-background-jobs.md).
- `EmailService.send()` reads each attachment through its file provider, applies the connection's `redirectTo` outside production, downloads `invoice.mjml` from `email.templateFs` (`email-templates`), renders it and sends. It counts, logs and emits `EmailSent`. See [Send a templated email with attachments](../email/recipes/01-send-a-templated-email.md).
- The job's attempts, progress and result are in `queue_jobs`; `RetryCount` sets how many times a failed run is retried. See [Run a background job and track its progress](../queue/recipes/01-run-a-background-job.md).

## Variations

- **A mail without a document.** Skip the job: `EmailService.sendDeferred(email)` queues an `EmailSend` job and `spinajs email-server` sends it, with `EmailSendFailed` after the last attempt. See [Send email in the background](../email/recipes/02-send-in-the-background.md).
- **Reminders later.** `emailDeferred({ ..., schedule: { delay: 3 * 24 * 60 * 60 * 1000 } })` queues a mail for a later time, where the transport supports scheduling.
- **Render in a separate process.** [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md) schedules the render with `scheduleRenderPdf()`, runs Chromium in a forked process and uploads the PDF to a provider.
- **Progress from the PDF engine.** Pass `{ onProgress }` as the fifth argument of `renderToFile()` and forward the snapshots to `progress()`; see [Render progress](../templates-pdf/04-render-progress.md).
- **Mail with a secret.** A reset link must not land in logs or on the queue: put it in `redact`; see [Send a mail with secrets](../email/recipes/03-send-a-mail-with-secrets.md).
- **A sender per tenant.** Read the sender from a config path of your own with `@Config`, pass it as `from`, and list that path in `tenancy.config.overridable`; see [Give each tenant its own configuration values](../tenancy/recipes/06-give-tenants-their-own-settings.md).

## Pitfalls

- **The package routes mail jobs to a black hole.** `EmailSend`, `EmailSent` and `EmailSendFailed` ship routed to `email-queue-black-hole`. Route them to a real connection when you use `sendDeferred()` or consume the events.
- **Do not queue twice.** Inside a job call `send()`, not `sendDeferred()`: the job is already the retry unit.
- **The PDF folder is not created for you** when the output path has missing folders. Render into an existing directory such as the OS temp dir, or call `ensureParentDir()` from `@spinajs/templates`.
- **Keep the payload small.** The job travels as JSON: pass ids and display values, not rows or buffers.
- **Mails go out at least once.** A job that sent and then failed before it finished is run again and mails again. Keep the work after `send()` small, or record the sent `emailId` and skip it on a retry.

## See also

- [email recipes](../email/recipes/README.md)
- [templates recipes](../templates/recipes/README.md)
- [Keep development and test mail away from real inboxes](../email/recipes/04-keep-mail-away-from-real-inboxes.md)
- [`@spinajs/templates-pdf`](../templates-pdf/README.md)
