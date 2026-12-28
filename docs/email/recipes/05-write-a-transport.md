# Write a transport for another mail provider

Subclass `EmailSender` to deliver mail through an HTTP mail API, a file outbox or anything else, and select it per connection with `service`. The email service keeps doing everything around the delivery: attachment reads, redirect, redaction, metrics, events and the queue.

## When to use

- Your mail provider offers an HTTP API with its own stored templates instead of SMTP.
- You want a different delivery per connection: an API for transactional mail, SMTP for bulk.
- You want to change only how the mail leaves the process, not the pipeline around it.

## What you need

- Packages: `@spinajs/email`, `@spinajs/di`, `@spinajs/configuration`
- The provider's endpoint and API key, kept in an environment variable.

## Steps

1. Subclass `EmailSender` and register it with `@Injectable(EmailSender)` and `@NewInstance()`: the first adds it to the transports `service` is matched against, the second gives every connection its own instance. The constructor receives the whole connection entry; keep it in `Options`.
2. Describe the connection entry with `@OptionsSchema`: it is checked before the sender is created, so a missing required option fails the resolve of `EmailService`. A top-level key that the schema does not declare is only logged as a warning, so declare `redirectTo` too: `EmailService` reads it from every connection. An option that reads `null` counts as not set. See [Options schemas](../../configuration/06-schema-validation.md#options-schemas).
3. In `send()`, read attachments with `attachmentFile()`: it returns the file the service already read as the caller. Throw on failure, through `redactError()`.

```ts sample
import { readFile } from 'node:fs/promises';
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import { attachmentFile, EmailConnectionOptions, EmailSender, IEmail } from '@spinajs/email';
import { redactError } from '@spinajs/util';

interface MailApiOptions {
  endpoint: string;
  apiKey: string;
}

@Injectable(EmailSender)
@NewInstance()
@OptionsSchema({
  type: 'object',
  required: ['options'],
  properties: {
    defaults: { type: 'object' },
    // read by EmailService
    redirectTo: { type: 'array', items: { type: 'string' } },
    options: {
      type: 'object',
      required: ['endpoint', 'apiKey'],
      properties: {
        endpoint: { type: 'string', minLength: 1 },
        apiKey: { type: 'string', minLength: 1 },
      },
    },
  },
})
export class MailApiEmailSender extends EmailSender {
  constructor(public Options: EmailConnectionOptions) {
    super();
  }

  protected get Api(): MailApiOptions {
    return this.Options.options as MailApiOptions;
  }

  public async send(email: IEmail): Promise<void> {
    const attachments = await Promise.all(
      (email.attachements ?? []).map(async (a) => ({
        filename: a.name,
        contentId: a.cid,
        content: (await readFile(await attachmentFile(a, this.DefaultFileProvider))).toString('base64'),
      })),
    );

    const response = await fetch(this.Api.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.Api.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: email.from ?? this.Options.defaults?.mailFrom,
        to: email.to,
        cc: email.cc,
        bcc: email.bcc,
        replyTo: email.replyTo,
        subject: email.subject,
        text: email.text,
        templateId: email.templateId,
        variables: email.model,
        tags: email.tag ? [email.tag] : [],
        attachments,
      }),
    });

    if (!response.ok) {
      // The provider may echo the request body back, secrets included.
      throw redactError(new IOFail(`Mail API answered ${response.status}: ${await response.text()}`), email.redact);
    }
  }
}
```

4. Import the module before `EmailService` is first resolved, and name the class in a connection:

```ts sample
const config = {
  email: {
    defaultConnection: 'transactional',
    connections: [
      {
        name: 'transactional',
        service: 'MailApiEmailSender',
        defaults: { mailFrom: 'Acme <hello@acme.com>' },
        options: { endpoint: 'https://mail.example.net/v1/send', apiKey: process.env.MAIL_API_KEY },
      },
      { name: 'bulk', service: 'EmailSenderSmtp', host: 'smtp.acme.com', port: 587 },
    ],
  },
};

export default config;
```

5. Send as usual. With a provider-side template, pass `templateId` and the values in `model`:

```ts sample
import { emailSend } from '@spinajs/email';

export async function sendShippingNotice(customer: string, orderNo: string, trackingUrl: string): Promise<void> {
  await emailSend({
    connection: 'transactional',
    to: [customer],
    subject: `Order ${orderNo} is on its way`,
    templateId: 'shipping-notice-v2',
    model: { OrderNo: orderNo, TrackingUrl: trackingUrl },
    tag: 'orders',
  });
}
```

## How it works

1. `EmailService` declares `@AutoinjectService('email.connections', EmailSender) Senders`. When the service is built, the container finds, for each connection entry, the `EmailSender` registration whose class name equals `service`, and constructs it with the entry.
2. It awaits each sender's `resolve()`. `EmailSender.resolve()` looks up the `email.templateFs` filesystem into `defaultTemplateFs`.
3. The senders go into a map keyed by `ServiceName`, which is `Options.name`.
4. `send()` picks `Senders.get(email.connection)` and calls your `send()` with a copy of the mail: attachments already read, recipients already redirected.

Details: [Transports](../02-transports.md).

## Variations

- **Tweak SMTP instead of replacing it.** Subclass `EmailSenderSmtp`, register the subclass under `EmailSender` and name it in `service`; see [Extending the SMTP sender](../../email-smtp-transport/04-extending-the-smtp-sender.md).
- **Render templates in your transport.** For a string `template`, download the file from `this.defaultTemplateFs`; for `{ file, fs }`, from `getFs(fs)`. Then render with `@spinajs/templates`, as `EmailSenderSmtp` does.
- **Change the pipeline, not the delivery.** To add a BCC to every billing mail, limit attachment sizes or validate mail before any transport runs, subclass `DefaultEmailService` and override `send()` or `readAttachments()`; see [Replacing or extending `EmailService`](../03-email-service.md).
- **A file outbox for development** that writes each mail as JSON to a filesystem: see [Transports](../02-transports.md#custom-transport-local-outbox-for-development).

## Pitfalls

- **`@Injectable()` without `EmailSender` is not enough.** The class is then registered only as itself, and the connection fails with `ServiceNotFound`.
- **Call `super.resolve()`** when you override `resolve()`; it sets up `defaultTemplateFs`.
- **One broken connection fails them all.** Every sender is built and resolved when `EmailService` is, so a failing `resolve()` blocks every mail.
- **Read attachments with `attachmentFile()`, not from `path`.** Reading `path` yourself reads again, as whoever runs the transport, and skips the permission check the service already made.
- **Keep class names in production builds.** `service` is matched by class name, and a minifier that renames classes breaks the lookup.
- **Redact before you log**, not only before you throw: `redactError(err, email.redact)`.

## See also

- [Transports](../02-transports.md)
- [Attachments](../05-attachments.md)
- [Secret redaction](../07-secret-redaction.md)
- [`@spinajs/email-smtp-transport`](../../email-smtp-transport/README.md)
- [Keep development and test mail away from real inboxes](04-keep-mail-away-from-real-inboxes.md)
