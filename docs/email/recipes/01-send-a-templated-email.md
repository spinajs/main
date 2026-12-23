# Send a templated email with attachments

Configure an SMTP connection, keep your templates and files on `@spinajs/fs` filesystems, and send an HTML mail with a PDF and an inline logo in one `EmailService.send()` call. The service reads the files, the transport renders the template and talks SMTP, and every sent mail is counted, logged and published as an `EmailSent` event.

## When to use

- A request or job must send a mail now and wait for the result: an invoice, an order confirmation, a report.
- The mail body is a template filled from data, and files ride along as attachments.

## What you need

- Packages: `@spinajs/email`, `@spinajs/email-smtp-transport`, `@spinajs/fs`
- An SMTP server and its credentials.
- A filesystem for templates. The shipped `email.templateFs` is `'email-templates'`; register a provider under that name or point the key at yours.
- A filesystem for attachments: `fs.defaultProvider`, or a provider named on each attachment.

## Steps

1. Configure the filesystems and one SMTP connection. `service: 'EmailSenderSmtp'` selects the transport class; `name` is what a mail uses to pick the connection.

```ts sample
const config = {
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
        resilience: { retries: 2, delay: 500, timeout: 30000 },
      },
    ],
  },
};

export default config;
```

2. Write the template. Importing `@spinajs/email` registers the MJML renderer, so an `.mjml` file needs no extra engine: handlebars fills the `{{values}}` from `model`, then MJML turns the result into HTML. `cid:logo` points at the attachment with `cid: 'logo'`.

```html
<!-- templates/email/invoice.mjml -->
<mjml>
  <mj-body>
    <mj-section>
      <mj-column>
        <mj-image src="cid:logo" width="120px" />
        <mj-text>Hello {{CustomerName}},</mj-text>
        <mj-text>invoice {{InvoiceNo}} for {{Total}} is attached.</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
```

3. Import the SMTP transport once at startup, so `EmailSenderSmtp` registers itself, and send through `EmailService`. Read the connection name from config instead of repeating it in every call.

```ts sample
import '@spinajs/email-smtp-transport';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { EmailService } from '@spinajs/email';

@Injectable()
export class InvoiceMailer {
  @Autoinject(EmailService)
  protected Emails: EmailService;

  @Config('email.defaultConnection')
  protected Connection: string;

  public async sendInvoice(customer: { email: string; name: string }, invoiceNo: string, total: string): Promise<void> {
    await this.Emails.send({
      connection: this.Connection,
      to: [customer.email],
      replyTo: 'accounts@acme.com',
      subject: `Invoice ${invoiceNo}`,
      template: 'invoice.mjml',
      model: { CustomerName: customer.name, InvoiceNo: invoiceNo, Total: total },
      lang: 'en',
      tag: 'billing',
      emailId: `invoice-${invoiceNo}`,
      attachements: [
        { name: `${invoiceNo}.pdf`, path: `invoices/${invoiceNo}.pdf` },
        { name: 'logo.png', path: 'brand/logo.png', cid: 'logo' },
      ],
    });
  }
}
```

`send()` resolves once the SMTP server accepted the mail, and rejects with the transport's error otherwise.

## How it works

`DefaultEmailService.send()` runs one pipeline for every mail:

1. It finds the `EmailSender` built for `connection` (one per `email.connections` entry).
2. It reads each attachment through its filesystem, as the caller, so a guarded filesystem checks the sender's `fs:read` right.
3. Outside production it applies the connection's `redirectTo`, see [Keep development and test mail away from real inboxes](04-keep-mail-away-from-real-inboxes.md).
4. It calls the transport inside the `email.send` metric span. `EmailSenderSmtp` falls back to `defaults.mailFrom`, downloads `invoice.mjml` from `email.templateFs`, renders it, and sends with the `resilience` timeout and retries.
5. It counts `email.sent` or `email.send.failed`, logs the subject and the recipient count, and emits `EmailSent` on the queue.

Details: [Sending email](../01-sending-email.md), [Attachments](../05-attachments.md), and the transport side in [`@spinajs/email-smtp-transport`](../../email-smtp-transport/02-sending-mail.md).

## Variations

- **Plain text, no template.** Set `text` and leave out `template`.
- **A template on another filesystem.** `template: { file: 'invoice.mjml', fs: 'billing-templates' }`.
- **An attachment on S3 or another provider.** Add `provider: 'invoices-s3'` to the attachment; without it `fs.defaultProvider` is used.
- **No class at hand.** `emailSend(email)` resolves `EmailService` and calls `send()`:

```ts sample
import { emailSend } from '@spinajs/email';

export async function notifyOpsOfFailedImport(fileName: string, rows: number): Promise<void> {
  await emailSend({
    connection: 'main',
    to: ['ops@acme.com'],
    subject: `Import of ${fileName} failed`,
    text: `The import stopped after ${rows} rows. See the import log for details.`,
    tag: 'imports',
  });
}
```

- **React to sent mails**, eg. to write a CRM timeline. Route `EmailSent` to a real queue connection (see [Send email in the background](02-send-in-the-background.md#steps)) and consume it:

```ts sample
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { EmailSent } from '@spinajs/email';

export async function recordSentMails(timeline: (to: string[], subject: string) => Promise<void>): Promise<void> {
  const queue = await DI.resolve(QueueService);

  await queue.consume<EmailSent>(EmailSent, async (sent) => {
    await timeline(sent.To, sent.Subject);
  });
}
```

- **Refuse undeliverable addresses before you send.** That is the job of [`@spinajs/email-verification`](../../email-verification/README.md): it checks the domain of an address at sign-up.
- **Several connections.** Add entries with other names, eg. a `bulk` connection for newsletters next to `main`, and pick one per mail with `connection`.

## Pitfalls

- **`connection` is required.** `send()` never falls back to `email.defaultConnection`; an unknown name throws `InvalidOperation`.
- **A name in `email.templateFs` must be a registered filesystem**, and `fsService` must be resolved before `EmailService`. Every sender looks the name up when `EmailService` is first resolved, and a missing one fails all connections. An app that sends no template files sets the key to `''`.
- **Every connection connects when `EmailService` is first resolved.** `EmailSenderSmtp` verifies its server there, so a server that is down fails that resolve, not the first mail.
- **The field is spelled `attachements`.** A correctly spelled `attachments` key is a type error in TypeScript and is ignored at runtime.
- **The subject is logged at info level** and copied into `EmailSent`. Keep codes and tokens out of it; see [Send a mail that carries a token or code](03-send-a-mail-with-secrets.md).

## See also

- [Sending email](../01-sending-email.md)
- [Attachments](../05-attachments.md)
- [`@spinajs/email-smtp-transport`: SMTP connection](../../email-smtp-transport/01-smtp-connection.md)
- [`@spinajs/templates-mjml`](../../template-mjml/README.md)
- [Send email in the background](02-send-in-the-background.md)
