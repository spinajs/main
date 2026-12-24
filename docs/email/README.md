# `@spinajs/email`

Sends email through named connections, at once or from a queue worker. It reads attachments with the rights of the caller, redirects mail on test stacks, keeps secrets out of queues and logs, and emits an event for each sent mail.

## Install

```sh
npm install @spinajs/email
```

Add a transport for real mail:

```sh
npm install @spinajs/email-smtp-transport
```

## Features

### Sending

| Feature | What it does |
| --- | --- |
| [Sending email](01-sending-email.md) | Send a mail now, from a template or plain text, on the connection you name |
| [Deferred sending](04-deferred-sending.md) | Let a worker send the mail later, with retries or on a schedule; needs a broker |
| [Attachments](05-attachments.md) | Attach files from a local disk, S3 or another `@spinajs/fs` file system |
| [Password mails](08-password-mailer.md) | Send reset, invite and sign-in code mails; needs `@spinajs/users` or your own registration |
| [CLI commands](09-cli-commands.md) | Send one mail from the shell, or run the worker for deferred mails |
| [Mail language](10-mail-language.md) | Render one template in the language of each mail; you translate the subject |

### Safety

| Feature | What it does |
| --- | --- |
| [Recipient redirect](06-recipient-redirect.md) | Send every mail of a dev or staging connection to a test inbox; off on production |
| [Secret redaction](07-secret-redaction.md) | List the tokens and links of a mail to keep them out of queues, events and logs |

### Extending

| Feature | What it does |
| --- | --- |
| [Transports (`EmailSender`)](02-transports.md) | Write a transport for another mail provider and choose it per connection |
| [Replacing or extending `EmailService`](03-email-service.md) | Write a subclass that changes one step of sending, or replace the service in tests |
| [Recipes](recipes/README.md) | Step-by-step guides, from a templated mail to background sending and your own transport |

## Quick start

Configure a connection, here with the SMTP transport, and send a mail on it. Import `@spinajs/email-smtp-transport` once in your app: the import registers the class named in `service`.

```ts title="config/email.ts"
export default {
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
};
```
```ts sample title="src/invoice-notice.ts"
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export async function sendInvoiceNotice(customer: string, invoiceNo: string): Promise<void> {
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'main',
    to: [customer],
    subject: `Invoice ${invoiceNo}`,
    text: `Your invoice ${invoiceNo} is ready in the customer portal.`,
    tag: 'billing',
  });
}
```

The shipped `email.templateFs` is `'email-templates'`. Register an `fs` provider with that name and resolve `fsService` before `EmailService`, or set `email.templateFs: ''` when no mail uses a template file; see [Transports](02-transports.md#important-behaviour).

## Not in this package

It does not talk SMTP and does not render templates: the transport of the connection does both. Install [`@spinajs/email-smtp-transport`](../email-smtp-transport/README.md) or write your own `EmailSender`. The transports shipped here send nothing.

## Extension points at a glance

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Email service | `EmailService`, singleton | `DefaultEmailService` | your subclass | `DI.register(MyService).as(EmailService)`; see [03](03-email-service.md) |
| Transport per connection | `EmailSender`, new instance per connection entry, picked by class name in `email.connections[].service` | none configured | `BlackHoleEmailSender`, `EmailSenderSmtp` ([`email-smtp-transport`](../email-smtp-transport/README.md)) | `@Injectable(EmailSender) @NewInstance()` class; see [02](02-transports.md) |
| Password mailer | not registered here; `@spinajs/users` registers it as `PasswordMailer` | `EmailPasswordMailer` | your `PasswordMailer` | subclass and override `compose()`; see [08](08-password-mailer.md) |
| Sent and failed events | queue events `EmailSent`, `EmailSendFailed` | routed to a black-hole queue | any queue connection | `queue.routing` plus `QueueService.consume()`; see [04](04-deferred-sending.md) |
| Config schema bootstrapper | `Bootstrapper`, `EmailBootstrapper` | registers the `email` config schema | none | not meant to be replaced |

## Related packages

- [`@spinajs/email-smtp-transport`](../email-smtp-transport/README.md): the SMTP `EmailSender`, template rendering and in-process retry.
- [`@spinajs/queue`](../queue/README.md): carries `EmailSend` jobs and the `EmailSent` and `EmailSendFailed` events.
- [`@spinajs/fs`](../fs/README.md): the filesystems attachments and templates are read from.
- [`@spinajs/configuration`](../configuration/README.md): `@AutoinjectService` builds the per-connection senders from `email.connections`.
- [`@spinajs/di`](../di/README.md): registration and lifetimes of `EmailService` and `EmailSender`.
- [`@spinajs/templates`](../templates/README.md): renders `IEmail.template` inside the SMTP transport.
- [`@spinajs/users`](../users/README.md): registers `EmailPasswordMailer` and sends lifecycle mails through `EmailService`.
- [`@spinajs/authz-fs`](../authz-fs/README.md): a filesystem whose `authz.fs.<name>.mode` is `enforce` or `audit` checks `fs:read` on attachments as the sending principal.
