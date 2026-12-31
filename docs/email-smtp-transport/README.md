# `@spinajs/email-smtp-transport`

The SMTP transport for `@spinajs/email`. `EmailSenderSmtp` sends each mail through a `nodemailer` SMTP transporter: it renders the template, attaches the files, and guards the send with a timeout and retries.

## Install

```sh
npm install @spinajs/email-smtp-transport
```

## Features

| Feature | What it does |
| --- | --- |
| [SMTP connection](01-smtp-connection.md) | Configure one server per connection; a wrong host or password fails at boot |
| [Sending mail](02-sending-mail.md) | See how a mail gets its sender, HTML body and attachments, without secrets in errors |
| [Send resilience](03-send-resilience.md) | Set the timeout and the retries that carry a send over a short outage |
| [Extending the SMTP sender](04-extending-the-smtp-sender.md) | Write a subclass that changes the connection, the send or the retries |
| [Recipes](recipes/README.md) | Step-by-step guides for providers with TLS, OAuth2 sign-in and bulk mail |

## Quick start

Configure one SMTP connection, import the package once so `EmailSenderSmtp` registers itself, and send through `EmailService`.

```ts sample
import '@spinajs/email-smtp-transport';
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

// config/email.ts
export const config = {
  email: {
    defaultConnection: 'smtp-main',
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'smtp-main',
        host: 'smtp.example.com',
        port: 587,
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'no-reply@example.com' },
      },
    ],
  },
};

export async function sendWelcome(address: string) {
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'smtp-main',
    to: [address],
    subject: 'Welcome to Example',
    text: 'Your account is ready.',
  });
}
```

## Not in this package

It does not queue, redirect or count mail, and it emits no events: `EmailService` from `@spinajs/email` does that and calls this transport. It has no provider-side templates: `IEmail.templateId` is ignored.

## Related packages

- [`@spinajs/email`](../email/README.md): `EmailService`, `IEmail`, `EmailSender` and the `email.*` configuration this transport plugs into.
- [`@spinajs/templates`](../templates/README.md): the `Templates` service that renders `IEmail.template`.
- [`@spinajs/fs`](../fs/README.md): the filesystems templates and attachments are read from.
- [`@spinajs/util`](../util/README.md): `ResiliencePipelineBuilder`, the timeout and retry strategies used around the send.
- [`@spinajs/di`](../di/README.md): the container `EmailSenderSmtp` is registered in.
