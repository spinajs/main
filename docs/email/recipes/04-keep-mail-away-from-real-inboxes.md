# Keep development and test mail away from real inboxes

Send every staging mail to a QA inbox with `redirectTo`, drop local mail with a black-hole connection, and record mail in tests with a small transport of your own. Your code keeps calling `EmailService` the same way in every environment; only the configuration changes.

## When to use

- A staging stack uses a copy of production data and must exercise the real SMTP path without mailing customers.
- Developers run the app locally without an SMTP server.
- Integration tests must assert which mails were sent, with which subject and recipients.

## What you need

- Packages: `@spinajs/email`, and `@spinajs/email-smtp-transport` for the staging case.
- Per-environment config files, see [Environments](../../configuration/02-environments.md): a file named `email.staging.js` (or `.json`) loads only when the app runs with `APP_ENV=staging`, `email.dev.js` only in development.

## Steps

1. **Staging: redirect.** Add `redirectTo` to the connection in the staging config only. Every mail on it goes to the listed inboxes, and the subject records the real recipients.

```ts sample
// config/email.staging.ts in your app, built to email.staging.js
const config = {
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

export default config;
```

A mail to four customers then arrives at `qa-inbox@acme.com` with the subject `[DEV->anna@client.com,bob@client.com,carol@client.com +1 more] Invoice INV-104`.

2. **Local: black hole.** Point the connection at `BlackHoleEmailSender`. It sends nothing and logs `Email <subject> sent to black hole`, but still reads every attachment, so a missing file or a refused read fails as it would in production.

```ts sample
// config/email.dev.ts in your app, built to email.dev.js
const config = {
  email: {
    connections: [{ name: 'main', service: 'BlackHoleEmailSender' }],
  },
};

export default config;
```

3. **Tests: record.** Register a transport that keeps every mail it is handed, and name it in the test config. The mail still goes through the whole `send()` pipeline: attachments, redirect, redaction, metrics and `EmailSent`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { EmailConnectionOptions, EmailSender, IEmail } from '@spinajs/email';

@Injectable(EmailSender)
@NewInstance()
export class RecordingEmailSender extends EmailSender {
  // Static: each connection gets its own sender instance, and tests cannot reach them.
  public static readonly Sent: IEmail[] = [];

  constructor(public Options: EmailConnectionOptions) {
    super();
  }

  public async send(email: IEmail): Promise<void> {
    RecordingEmailSender.Sent.push(email);
  }
}

export function mailsTo(address: string): IEmail[] {
  return RecordingEmailSender.Sent.filter((m) => m.to.includes(address));
}

export const testEmailConfig = {
  email: {
    connections: [{ name: 'main', service: 'RecordingEmailSender' }],
  },
};
```

Clear `RecordingEmailSender.Sent.length = 0` between tests.

## How it works

- `redirectRecipients()` returns a copy of the mail with `to` replaced, `cc` and `bcc` removed and the subject prefixed. Only the transport gets the copy; logs and `EmailSent` keep the original.
- `DefaultEmailService` checks production on every send. When `configuration.isProduction` is `true`, `redirectTo` is ignored, and at startup an error is logged for each connection that sets it.
- `email.connections[].service` is matched against the class names of everything registered under `EmailSender`, so a test transport is selected like any other.

Details: [Recipient redirect](../06-recipient-redirect.md) and [Transports](../02-transports.md#shipped-senders).

## Variations

- **Smoke-test a new stack from the shell**: `spinajs email-send -c main -f staging@acme.com -t anna@client.com -s "Smoke test" -ct "Hello"` sends through the redirect, so it lands in the QA inbox. See [CLI commands](../09-cli-commands.md).
- **Redirect one connection, leave another alone.** `redirectTo` is per connection; an internal `ops` connection can keep its real recipients.
- **Preview a redirect** without sending, eg. in a unit test:

```ts sample
import { IEmail, redirectRecipients } from '@spinajs/email';

const invoice: IEmail = {
  connection: 'main',
  to: ['anna@client.com', 'bob@client.com'],
  cc: ['accounts@client.com'],
  subject: 'Invoice INV-104',
};

// to: ['qa-inbox@acme.com'], cc: undefined, subject: '[DEV->anna@client.com,bob@client.com] Invoice INV-104'
export const preview = redirectRecipients(invoice, ['qa-inbox@acme.com']);
```

- **Silent, without the attachment reads**: `service: 'BlackHoleEmailTransport'` has an empty `send()` and logs nothing.
- **Replace the whole service in tests** when the pipeline itself must not run: see [Replacing or extending `EmailService`](../03-email-service.md#replace-record-mails-in-integration-tests).

## Pitfalls

- **Keep `redirectTo` out of config shared with production.** The production guard is a safety net, not the switch.
- **Check `configuration.isProduction` on staging.** A staging config that sets it to `true` turns the redirect off, and real people get the mail.
- **An environment file replaces the whole `email.connections` list.** Arrays in app config files replace each other, so repeat every connection the environment needs, not only the changed one.
- **A name in `email.templateFs` must be a registered filesystem** in every environment, the black hole and test transports included: each `EmailSender` checks it when `EmailService` is first resolved. A test configuration without templates sets it to `''`, which skips the check.
- **A test transport registered after `EmailService` was resolved is not used.** Import it before the first resolve, or clear the cache with `DI.uncache(EmailService)`.
- **`service` is a class name.** A bundler that renames classes breaks the lookup.

## See also

- [Recipient redirect](../06-recipient-redirect.md)
- [Transports](../02-transports.md)
- [Environments](../../configuration/02-environments.md)
- [Write a transport for another mail provider](05-write-a-transport.md)
