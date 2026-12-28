# SMTP connection

Each entry in `email.connections` with `service: 'EmailSenderSmtp'` becomes one `EmailSenderSmtp` instance with its own `nodemailer` transporter. The instance connects to the SMTP server and verifies it when it is resolved, so a wrong host or password fails the boot, not the first mail.

## How it works

1. **Registration.** Importing `@spinajs/email-smtp-transport` runs `@Injectable(EmailSender)` and `@NewInstance()` on `EmailSenderSmtp`. The class is registered under the `EmailSender` token and as itself.
2. **Selection.** `EmailService` (from `@spinajs/email`) injects its `Senders` map with `@AutoinjectService('email.connections', EmailSender)`. For every connection entry, DI finds the `EmailSender` registration whose class name equals the entry's `service`, and resolves it with the whole entry as the constructor argument.
3. **Check and construction.** `@AutoinjectService` checks the entry against the options schema of the class: it fills defaults, coerces the strings of environment variables and refuses a bad value with `InvalidConfiguration`, before the instance exists. `new EmailSenderSmtp(options)` stores the checked copy in `Options`. `ServiceName` returns `Options.name`, so the `Senders` map is keyed by connection name.
4. **`EmailSender.resolve()`.** The base class reads `email.templateFs` and looks up that filesystem with `getFs()`. A name that is not registered throws `ResolveException`; `''` skips the lookup.
5. **`EmailSenderSmtp.resolve()` builds the transporter options.** `host`, `port`, `secure` (from `ssl`) and, when `user` or `password` is set, `auth: { user, pass }` are merged with `Object.assign` with the entry's `options` object, which wins.
6. **Checks the host, logs and creates the transporter.** A `host` that is not a host name or IP address rejects with `InvalidArgument`; see [Host and url](#host-and-url). It logs `Creating connection to smtp: <user> at <server>` at `info`, `<server>` being `smtp://<host>:<port>` (`smtps://` with `ssl`), then calls `nodemailer.createTransport(options)`.
7. **Builds the send pipeline.** `buildSendPipeline()` creates the timeout and retry pipeline; see [Send resilience](03-send-resilience.md).
8. **Verifies.** `Transporter.verify()` opens a connection, runs `EHLO`, TLS and authentication, and closes it. On failure it logs at `error` and throws `UnexpectedServerError('Cannot verify smtp connection <name> (<server>)')` with the `nodemailer` error as its cause.
9. **Ready.** It logs `Email smtp connection <name> on host <server> established !` at `success`.

```mermaid
sequenceDiagram
  participant App
  participant ES as EmailService
  participant DI
  participant S as EmailSenderSmtp
  participant NM as nodemailer
  App->>DI: resolve(EmailService)
  DI->>DI: read email.connections
  DI->>DI: check entry against the options schema of EmailSenderSmtp
  DI->>S: new EmailSenderSmtp(checked entry)
  DI->>S: resolve()
  S->>S: EmailSender.resolve(): getFs(email.templateFs)
  S->>NM: createTransport({ host, port, secure, auth, ...entry.options })
  S->>S: buildSendPipeline()
  S->>NM: verify()
  NM-->>S: ok, or error -> UnexpectedServerError
  DI-->>ES: Senders = Map(name -> sender)
```

## Configuration

Keys of one entry in `email.connections`. The `email` schema of `@spinajs/email` checks what every transport shares (`name` and `service` are required); the options schema on `EmailSenderSmtp` checks the rest and fills the defaults.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `email.connections[].service` | `string` | none, required | `'EmailSenderSmtp'`, or the class name of any other `EmailSender` registration | Selects the transport class. |
| `email.connections[].name` | `string` | none, required | unique among connections | Connection name; `IEmail.connection` refers to it. |
| `email.connections[].host` | `string` | `nodemailer` default (`localhost`) | host name or IP address alone | SMTP server. See [Host and url](#host-and-url). |
| `email.connections[].port` | `number` | `nodemailer` default (`587`, or `465` when `ssl` is `true`) | integer `1` to `65535` | SMTP port. |
| `email.connections[].ssl` | `boolean` | `nodemailer` default (`true` for port `465`, else `false`) | `true`, `false` | Passed as `secure`. `true` opens TLS at connect (port 465). `false` connects in plain text and upgrades with `STARTTLS` when the server offers it; without the offer the login goes in plain text. Set `options.requireTLS: true` to refuse that. |
| `email.connections[].user` | `string` | none | any | SMTP user, passed as `auth.user`. |
| `email.connections[].password` | `string` | none | any | SMTP password, passed as `auth.pass`. Set it together with `user`: one without the other fails the login. |
| `email.connections[].options` | `object` | none | any `nodemailer` SMTP transport option | Merged over the options above; see [Raw nodemailer options](#raw-nodemailer-options). |
| `email.connections[].defaults.mailFrom` | `string` | none | email address | Sender used when `IEmail.from` is empty. |
| `email.connections[].templates.defaults` | `object` | none | any | Values added to every template model; see [Sending mail](02-sending-mail.md). |
| `email.connections[].resilience.retries` | `number` | `2` | integer, `0` or more | See [Send resilience](03-send-resilience.md). |
| `email.connections[].resilience.delay` | `number` | `500` | ms, integer, `0` or more | See [Send resilience](03-send-resilience.md). |
| `email.connections[].resilience.timeout` | `number` | `30000` | ms, integer, `1` or more | See [Send resilience](03-send-resilience.md). |
| `email.connections[].redirectTo` | `string[]` | none | email addresses | Read by `EmailService`, not by this transport. See [`@spinajs/email`](../email/README.md). |
| `email.templateFs` | `string` | `'email-templates'` | a registered `fs` provider name, or `''` | Filesystem for string templates. Every sender resolves it at boot. |

A key set from an environment variable that is not defined counts as not set, and so does a `ConfigVar` that reads `null`. A key that is not in the table, on the entry itself, is logged as a warning and passed on.

```ts title="config/email.ts"
export default {
  email: {
    defaultConnection: 'smtp-main',
    templateFs: 'email-templates',
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'smtp-main',
        host: 'smtp.example.com',
        port: 465,
        ssl: true,
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'Example <no-reply@example.com>' },
        templates: { defaults: { supportUrl: 'https://example.com/support' } },
        resilience: { retries: 2, delay: 500, timeout: 30000 },
      },
    ],
  },
};
```

### Raw nodemailer options

`options` is merged with `Object.assign`, one level deep. Any `nodemailer` SMTP transport option works there, for example:

| You want | `options` value |
| --- | --- |
| A connection pool for bulk mail | `{ pool: true, maxConnections: 5, maxMessages: 100 }` |
| DKIM signing | `{ dkim: { domainName: 'example.com', keySelector: 'mail', privateKey: '<PEM>' } }` |
| OAuth2 instead of a password | `{ auth: { type: 'OAuth2', user: 'app@example.com', clientId: '...', clientSecret: '...', refreshToken: '...' } }` |
| Socket timeouts | `{ connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 60000 }` |
| A self-signed certificate on a dev server | `{ tls: { rejectUnauthorized: false } }` |

An `auth` object in `options` replaces the one built from `user` and `password` as a whole.

Only five keys inside `options` are checked: `port` (integer `1` to `65535`), and the flags `secure`, `pool`, `requireTLS` and `ignoreTLS`, so `'false'` from an environment variable turns a flag off. Every other key goes to `nodemailer` as written.

The entry is copied for the check. A class instance, a function or a buffer (`tls.ca`, `getSocket`) is passed on by reference; a plain object is copied, so an `options.logger` that keeps state on `this` must be a class instance.

### Host and url

`nodemailer` looks a `host` that is not an IP address up as written (c-ares `resolve4` / `resolve6`, which query the configured DNS servers, then `dns.lookup`). So `resolve()` rejects a `host` that holds an `@`, `:` (other than in an IPv6 literal), `/`, `\`, `?`, `#` or whitespace with `InvalidArgument('Email smtp connection <name> has a host that is not a host name: ...')`, before any lookup or connection: write the server name or IP address alone in `host`, the port in `port`, an IPv6 address without brackets, and the credentials in `user` / `password`. An `options.url` (`smtps://user:password@smtp.example.com:465`) is dialled instead of `host`, `port` and `auth`; one that `new URL()` rejects, that has an `@` after the host or a `\` before its last `@` is refused the same way, so percent-encode a `/`, `?`, `#`, `@` or `\` in its user name, password or query (`%2F`, `%3F`, `%23`, `%40`, `%5C`). nodemailer's SMTP transport parses a `url` in the query of `options.url` (`?url=`) again and dials that one, so it is checked the same way; a `proxy` inside that nested url is not checked, as nodemailer ignores it.

`nodemailer` reads a string `options.proxy` (`http://user:password@proxy.example.com:3128`, or `https:`, `socks:`, `socks4:`, `socks4a:`, `socks5:`) with the legacy `url.parse()` as well, so the same rule holds: a non-empty `options.proxy` that `new URL()` rejects, that has an `@` after the host or a `\` before its last `@` is refused with `InvalidArgument('Email smtp connection <name> has an options.proxy (or a proxy in options.url) that is not a URL: ...')` before `createTransport`, and the message does not quote the proxy. A proxy in the query of `options.url` (`?proxy=`), which nodemailer uses instead of `options.proxy` when a url is set, is checked the same way. A `proxy` that is not a string, or an empty one, is passed on unchanged; `nodemailer` ignores it. The package does not log `options.proxy`. A backslash in the user name or password (`smtp://user:pa\ss@…`, `socks5://user:pa\ss@…`) passes `new URL()` for a scheme other than `http:` / `https:`, but `url.parse()` reads it as `/` and takes the user name for the host; that is why a `\` before the last `@` is refused: write it `%5C`. A `\` after the host stays allowed (an `http:` proxy reads it as `/` in the path).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| SMTP sender | `EmailSender` token, and `EmailSenderSmtp` as itself; `@NewInstance()`, one instance per connection entry | `EmailSenderSmtp` | `BlackHoleEmailSender` (`@spinajs/email`), any `EmailSender` subclass | Set `service` of the entry to another class name, or subclass `EmailSenderSmtp`; see [Extending the SMTP sender](04-extending-the-smtp-sender.md) |
| `nodemailer` transporter | `protected Transporter`, created in `resolve()`; not in DI | SMTP transport from `createTransport()` | any `nodemailer` option via `options` | Override `resolve()`, call `super.resolve()`, then adjust `this.Transporter` |

## Important behaviour

- The SMTP server must be reachable at boot. `resolve()` calls `verify()`, so `DI.resolve(EmailService)` rejects with `UnexpectedServerError` when one connection fails. Every service that injects `EmailService` fails with it.
- Every sender needs the filesystem named by `email.templateFs` at boot, even a sender that sends only text. The shipped default is `'email-templates'`: register an `fs` provider with that name, and resolve `fsService` before `EmailService`, or set `email.templateFs` to `''`.
- `service` is matched against the class name, not against a string token. A subclass is selected by its own class name.
- `@NewInstance()`: two entries with `service: 'EmailSenderSmtp'` get two senders and two transporters. `DI.resolve(EmailSenderSmtp, [entry])` outside `EmailService` also builds and verifies a new one each time. It skips the options check, and the sender has no defaults of its own: pass `checkOptions(EmailSenderSmtp, entry)`.
- Without `user` and `password` no `auth` is passed, so the sender does not log in, even on a server that advertises `AUTH`.
- The `info` connect log line includes the SMTP user name. The package does not log the configured password, and prints an `options.url` without its user name, password and query. A server whose authentication error quotes the client's `AUTH` line gets no credential into the package's log lines or errors: when the password, its base64 (`AUTH LOGIN`) or the base64 of `\0user\0password` (`AUTH PLAIN`) occurs in a nodemailer error's message or SMTP response (each base64 form with or without its `=` padding; the raw password only from 4 characters, as SMTP carries only the base64 forms), the error logged at `error` and set as the cause of `UnexpectedServerError` (or rethrown by `send()`) is a copy of the same name with those forms replaced by `[redacted]`, keeping `code`, `command` and `responseCode`. This covers the credentials of `user` / `password`, of an `auth` in `options` and of the userinfo of `options.url`. For an `auth` of type `OAuth2`, the access token, refresh token and client secret (each from 4 characters) and the `AUTH XOAUTH2` argument (base64, with or without padding) are redacted the same way: a server that quotes that line, or a token endpoint whose error quotes the refresh token or client secret, gets none of them into the package's errors or log lines. An access token that nodemailer fetches after `resolve()` (with a refresh token or a service account: at verify, at the first send and after each expiry, for each pooled connection with a pool), or that a `provisionCallback` supplies, is redacted by its shape: any `AUTH XOAUTH2` argument of the configured user, with or without padding, and a quoted `Bearer <token>`. The user name alone is not redacted. Any other error is passed on unchanged. A logger object passed as `options.logger` receives nodemailer's lines with the same redaction, and with the values of `access_token`, `refresh_token`, `client_secret` and `id_token` in nodemailer's OAuth2 debug lines replaced by `[redacted]`. With `logger: true`, nodemailer writes its own console log, which the package does not redact; pass a logger object instead. With `debug: true`, nodemailer also logs each message's content to that logger; a mail's `redact` values are not redacted there, so do not combine `debug: true` with mails that carry secrets outside a test.
- An OAuth2 service account (`serviceClient`) without `privateKey` or `user` (with `pool: true` also without `user` and `service`), for which nodemailer would throw an unhandled `error` event and end the process, is refused at `resolve()` with `InvalidArgument('Email smtp connection <name> has an OAuth2 service account (serviceClient) without privateKey or user: ...')`.
- Without a pool and without `options.url`, an OAuth2 `auth` with neither `user` nor `service`, which nodemailer would use without logging in (the connection reported as established, then `530 Authentication required` at the first send, or an open relay delivering without the credential), is refused at `resolve()` with `InvalidArgument('Email smtp connection <name> has an OAuth2 auth without user: nodemailer would connect without logging in; set user')`. With `pool: true`, nodemailer logs in even without `user`, sending an `AUTH XOAUTH2` line with an empty user name; a provider that requires the mailbox refuses it at `verify()`, so `resolve()` rejects.
- The transporter is never closed. With `pool: true` the pooled sockets stay open until the process exits.

## Best practices

- Keep credentials out of config files: read them from the environment or from a secret configuration source (`@spinajs/configuration-aws-secretmanager-protocol`).
- Use `service: 'BlackHoleEmailSender'` for the same connection name in test and CI config, so boot does not need an SMTP server.
- Set `defaults.mailFrom` on every connection, so callers can leave `from` empty and the sender domain stays consistent with SPF and DKIM.
- Turn on `pool: true` only for connections that send in bursts; a pool keeps sockets open.

## Patterns and antipatterns

```ts
// Don't: resolve the sender by its token. DI picks the last EmailSender registration
// and constructs it without a connection entry.
const sender = await DI.resolve(EmailSender);

// Do: go through EmailService, which builds one sender per configured connection
const emails = await DI.resolve(EmailService);
await emails.send({ connection: 'smtp-main', to: ['ops@example.com'], subject: 'Report', text: '...' });
```

## Examples

### Separate transactional and bulk connections

```ts sample
import '@spinajs/email-smtp-transport';
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export const config = {
  email: {
    defaultConnection: 'transactional',
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'transactional',
        host: 'smtp.example.com',
        port: 587,
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
        defaults: { mailFrom: 'Example <no-reply@example.com>' },
      },
      {
        service: 'EmailSenderSmtp',
        name: 'newsletter',
        host: 'bulk.smtp.example.com',
        port: 587,
        user: process.env.BULK_SMTP_USER,
        password: process.env.BULK_SMTP_PASSWORD,
        defaults: { mailFrom: 'Example News <news@example.com>' },
        options: { pool: true, maxConnections: 5, maxMessages: 100 },
        resilience: { retries: 0 },
      },
    ],
  },
};

export async function sendNewsletter(recipients: string[], issue: string) {
  const emails = await DI.resolve(EmailService);

  for (const to of recipients) {
    await emails.sendDeferred({
      connection: 'newsletter',
      to: [to],
      subject: `Example News: ${issue}`,
      template: 'newsletter.handlebars',
      model: { issue },
    });
  }
}
```

### Check the SMTP credentials of one entry

A script that verifies one connection entry without booting the email service. `checkOptions()` applies the options schema, as `EmailService` does; `DI.resolve()` runs `resolve()`, which verifies the connection.

```ts sample
import { checkOptions } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { EmailConnectionOptions } from '@spinajs/email';
import { EmailSenderSmtp } from '@spinajs/email-smtp-transport';
import { UnexpectedServerError } from '@spinajs/exceptions';

export async function checkSmtp(entry: EmailConnectionOptions): Promise<boolean> {
  try {
    await DI.resolve(EmailSenderSmtp, [checkOptions(EmailSenderSmtp, entry)]);
    return true;
  } catch (err) {
    if (err instanceof UnexpectedServerError) {
      return false;
    }
    throw err;
  }
}
```

## Related

- [Sending mail](02-sending-mail.md): what the sender does with each `IEmail`.
- [Send resilience](03-send-resilience.md): the `resilience` keys.
- [Extending the SMTP sender](04-extending-the-smtp-sender.md): subclass the sender and select it with `service`.
- [`@spinajs/email`](../email/README.md): `EmailService`, the `email.*` keys, `redirectTo` and `BlackHoleEmailSender`.
- [`@spinajs/fs`](../fs/README.md): registering the `email-templates` filesystem.
