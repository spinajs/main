# Send through a mail provider over TLS

Point one `email.connections` entry at your provider's SMTP server, make TLS mandatory, and read the credentials from the environment. The connection is checked when the app boots, so a wrong host, certificate or password stops the boot instead of losing the first mail. In development the same connection name points at a local catch-all such as Mailpit, and your code does not change.

## When to use

- Mail goes out through a hosted SMTP service or your company relay, with a user name and password.
- The connection must never fall back to plain text, even when someone between you and the server strips the TLS offer.
- Developers need to see every mail the app sends, without an account at the provider.

## What you need

- Packages: `@spinajs/email`, `@spinajs/email-smtp-transport`
- The SMTP host, port and TLS mode your provider documents: port 587 with `STARTTLS`, or port 465 with TLS from the first byte.
- A registered `email-templates` filesystem, or `email.templateFs: ''`: every sender checks it at boot. See [SMTP connection](../01-smtp-connection.md#important-behaviour).
- For step 3: Mailpit or MailHog on the developer's machine.

## Steps

1. Configure the connection. On port 587 leave `ssl` off and set `requireTLS` in `options`: the sender then always sends `STARTTLS` and fails when the server refuses it. `tls` goes to Node's `tls.connect()`, so it can raise the minimum TLS version.

```ts sample
// config/email.ts in your app
const config = {
  email: {
    defaultConnection: 'main',
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'main',
        host: 'smtp.example.com',
        port: 587,
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'Example <no-reply@example.com>' },
        options: {
          requireTLS: true,
          tls: { minVersion: 'TLSv1.2' },
          connectionTimeout: 10000,
          socketTimeout: 20000,
        },
      },
    ],
  },
};

export default config;
```

For a provider that uses port 465, set `port: 465` and `ssl: true`, and drop `requireTLS`: the connection is encrypted before the server says anything.

2. Import the transport once and send through `EmailService`. The import registers `EmailSenderSmtp`; the first `DI.resolve(EmailService)` builds the sender and verifies the server.

```ts sample
import '@spinajs/email-smtp-transport';
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export async function sendReceipt(customer: string, orderNo: string): Promise<void> {
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'main',
    to: [customer],
    subject: `Receipt for order ${orderNo}`,
    text: `Thank you for order ${orderNo}.`,
  });
}
```

3. In development, point the same connection name at a local catch-all. Mailpit and MailHog accept any mail on port 1025 and show it in a web UI on port 8025 (`docker run -p 1025:1025 -p 8025:8025 axllent/mailpit`). Without `user` and `password` the sender does not log in.

```ts sample
// config/email.dev.ts in your app, built to email.dev.js, loaded only in development
const config = {
  email: {
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'main',
        host: 'localhost',
        port: 1025,
        defaults: { mailFrom: 'Example Dev <no-reply@example.com>' },
      },
    ],
  },
};

export default config;
```

Every mail, to any address, lands in the catch-all's inbox at `http://localhost:8025`.

## How it works

- `resolve()` passes `ssl` to nodemailer as `secure` and merges `options` over `host`, `port`, `secure` and `auth`, one level deep.
- With `secure: false`, nodemailer reads the server's `EHLO` reply and sends `STARTTLS` when the reply offers it, or always when `requireTLS` is set. Without `requireTLS` and without the offer it goes on in plain text and logs in there.
- Node checks the server certificate against its trusted CAs and against `host` (sent as SNI). A certificate that does not match fails the handshake.
- `resolve()` then calls `verify()`: connect, `EHLO`, TLS, login, close. A failure rejects with `UnexpectedServerError('Cannot verify smtp connection main (smtp://smtp.example.com:587)')`, the nodemailer error as its cause, with any credential in it replaced by `[redacted]`.
- The environment file is merged over `config/email.ts`, and arrays replace each other, so the development `connections` list replaces the production one. See [Use different values per environment](../../configuration/recipes/02-values-per-environment.md).

Details: [SMTP connection](../01-smtp-connection.md).

## Variations

- **Sign the mail with DKIM** when the provider does not sign it for you: add `dkim: { domainName: 'example.com', keySelector: 'mail', privateKey: process.env.DKIM_PRIVATE_KEY }` to `options`.
- **A relay with a private CA** (a company relay, a staging server): trust that CA with `tls: { ca: [process.env.SMTP_CA_PEM] }` instead of turning off certificate checks.
- **Secrets from a vault**: write a reference such as `aws-secrets://...` in `password` and let a configuration protocol resolve it. See [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- **No SMTP server at all in CI**: use `service: 'BlackHoleEmailSender'` for the same connection name. See [Keep development and test mail away from real inboxes](../../email/recipes/04-keep-mail-away-from-real-inboxes.md).

## Pitfalls

- **`ssl: true` on port 587, or `ssl: false` on port 465**, fails at boot: one side talks TLS, the other plain text. Match `ssl` to the port your provider documents.
- **Write the host name alone in `host`.** `smtp://smtp.example.com:587` or `user@smtp.example.com` is refused with `InvalidArgument` before any connection. See [Host and url](../01-smtp-connection.md#host-and-url).
- **The server must be reachable when the app boots.** `verify()` runs on the first `DI.resolve(EmailService)`, and every service that injects `EmailService` fails with it.
- **Do not copy `tls: { rejectUnauthorized: false }` from a dev setup into production.** It accepts any certificate, so a man in the middle gets the password.
- **Repeat every connection in the environment file.** The development file replaces the whole `email.connections` list, not only the entry you changed.

## See also

- [SMTP connection](../01-smtp-connection.md)
- [Send resilience](../03-send-resilience.md): the retry and timeout around each send.
- [Send a templated email with attachments](../../email/recipes/01-send-a-templated-email.md)
- [Sign in to Microsoft 365 or Google with OAuth2](02-sign-in-with-oauth2.md)
