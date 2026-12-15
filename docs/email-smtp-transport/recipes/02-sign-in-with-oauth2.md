# Sign in to Microsoft 365 or Google with OAuth2

Send from a Microsoft 365 or Google Workspace mailbox without storing its password. Put an OAuth2 client and a refresh token in the connection's `options.auth`; nodemailer trades the refresh token for an access token and logs in with `AUTH XOAUTH2`. The tokens never show up in the package's logs or errors.

## When to use

- The provider turned off password (basic) sign-in for SMTP, or your security policy forbids mailbox passwords in app config.
- The app sends from a shared mailbox such as `support@example.com`, and the mailbox owner can revoke the app's access without changing a password.
- Google Workspace: a service account with domain-wide delegation sends on behalf of a mailbox.

## What you need

- Packages: `@spinajs/email`, `@spinajs/email-smtp-transport`
- An OAuth2 client (app registration) at the provider, with SMTP sending allowed for the mailbox.
- A refresh token for the mailbox, obtained once through the provider's consent flow with offline access. Store it, and the client secret, as secrets. See [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- The values your provider documents for:

| Value | Microsoft 365 | Google Workspace |
| --- | --- | --- |
| `host`, `port` | SMTP host and port of the provider | SMTP host and port of the provider |
| `auth.accessUrl` | The v2.0 token endpoint of your Entra ID tenant | Leave out: nodemailer defaults to Google's token endpoint |
| `auth.customParams.scope` | The SMTP send scope plus `offline_access` | Leave out: the refresh token already carries the mail scope |

## Steps

1. Configure the connection with an `auth` object in `options`. Leave `user` and `password` of the entry empty: `options.auth` replaces the login built from them.

```ts sample
// config/email.ts in your app
const config = {
  email: {
    defaultConnection: 'support',
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'support',
        host: process.env.SMTP_HOST,
        port: 587,
        defaults: { mailFrom: 'Example Support <support@example.com>' },
        options: {
          requireTLS: true,
          auth: {
            type: 'OAuth2',
            user: 'support@example.com',
            clientId: process.env.SMTP_OAUTH_CLIENT_ID,
            clientSecret: process.env.SMTP_OAUTH_CLIENT_SECRET,
            refreshToken: process.env.SMTP_OAUTH_REFRESH_TOKEN,
            accessUrl: process.env.SMTP_OAUTH_TOKEN_URL,
            customParams: { scope: process.env.SMTP_OAUTH_SCOPE },
          },
        },
      },
    ],
  },
};

export default config;
```

2. Send as on any other connection. Keep `from` on the signed-in mailbox, or on an address it may send as: providers reject other senders.

```ts sample
import '@spinajs/email-smtp-transport';
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export async function answerTicket(customer: string, ticketNo: string, answer: string): Promise<void> {
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'support',
    to: [customer],
    replyTo: 'support@example.com',
    subject: `Re: ticket ${ticketNo}`,
    text: answer,
  });
}
```

## How it works

```mermaid
sequenceDiagram
  participant S as EmailSenderSmtp
  participant NM as nodemailer
  participant T as Token endpoint
  participant SMTP as SMTP server
  S->>S: resolve(): check auth, build redaction list
  S->>NM: createTransport(options), verify()
  NM->>T: POST refresh_token, client_id, client_secret, customParams
  T-->>NM: access token and its lifetime
  NM->>SMTP: EHLO, STARTTLS, AUTH XOAUTH2
  SMTP-->>NM: 235 accepted
  NM-->>S: verified, connection ready
```

- `resolve()` merges `options` over the entry one level deep, so the whole `auth` object comes from `options`.
- nodemailer posts the refresh token to `accessUrl` at `verify()` during boot, at the first send, and again after each expiry. A revoked refresh token or a wrong client secret therefore fails the boot with `UnexpectedServerError('Cannot verify smtp connection support (...)')`.
- The access token, refresh token, client secret and every `AUTH XOAUTH2` argument of the user, the ones fetched later included, are replaced by `[redacted]` in the errors and log lines of the sender. A logger object passed as `options.logger` gets nodemailer's lines with the same redaction.
- Two incomplete setups are refused at `resolve()` with `InvalidArgument`: an OAuth2 `auth` without `user` (nodemailer would connect without logging in), and a `serviceClient` without `privateKey` or `user` (nodemailer would end the process).

Details: [SMTP connection, important behaviour](../01-smtp-connection.md#important-behaviour).

## Variations

- **Google Workspace with a refresh token**: drop `accessUrl` and `customParams` from `auth`; the rest stays as in step 1.
- **Google service account with domain-wide delegation**: no refresh token and no consent per mailbox. `user` is the mailbox the service account sends as; nodemailer signs a JWT with `privateKey` and requests Google's full mail scope unless you set `scope`.

```ts sample
const config = {
  email: {
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'reports',
        host: process.env.SMTP_HOST,
        port: 465,
        ssl: true,
        defaults: { mailFrom: 'Example Reports <reports@example.com>' },
        options: {
          auth: {
            type: 'OAuth2',
            user: 'reports@example.com',
            serviceClient: process.env.GOOGLE_SA_CLIENT_ID,
            privateKey: process.env.GOOGLE_SA_PRIVATE_KEY,
          },
        },
      },
    ],
  },
};

export default config;
```

- **Several mailboxes**: one connection entry per mailbox, each with its own `auth`; pick one per mail with `IEmail.connection`.
- **Check new credentials before deploying them**: resolve one entry on its own, as in [Check the SMTP credentials of one entry](../01-smtp-connection.md#check-the-smtp-credentials-of-one-entry).

## Pitfalls

- **Do not set `logger: true` in `options` on these connections.** It makes nodemailer print its own console log, which the package does not redact. Pass a logger object instead, and leave `debug: true` off outside tests: it adds each message's content to that log.
- **Keep `user` inside `auth`.** The entry's top-level `user` and `password` are dropped when `options.auth` is set.
- **Each pooled connection fetches its own token.** With `pool: true`, the token endpoint gets a request for every new pooled connection (one per `maxMessages` mails) and after each expiry.
- **A refresh token can expire or be revoked** by the provider or the mailbox owner. The next boot, or the next token fetch at runtime, then fails; watch for `UnexpectedServerError` at boot and for failed sends.

## See also

- [SMTP connection](../01-smtp-connection.md#raw-nodemailer-options): other raw nodemailer options.
- [Send a mail that carries a token or code](../../email/recipes/03-send-a-mail-with-secrets.md): redaction of the mail content itself.
- [Send through a mail provider over TLS](01-send-through-a-provider-over-tls.md)
