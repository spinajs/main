# @spinajs/email-smtp-transport

For editing this package. Behaviour and API:
[docs/email-smtp-transport/README.md](../../docs/email-smtp-transport/README.md). Most of `src/index.ts` keeps SMTP
credentials away from logs, errors and DNS queries; code that looks redundant there usually covers a `nodemailer` quirk.

## Test

From `packages/email-smtp-transport`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/resilience.test.ts --grep "<name>" --bail`.

- `test/email.smtp.test.ts` connects to a real mail server: leave it out. New tests use `test/fake-smtp-server.ts` or
  `echoing-smtp-server.ts` on loopback, and `DnsTripwire` (`test/network-guards.ts`) when a host name is involved.

## Invariants

- **Host, `url`, proxy and OAuth2 checks run before `createTransport`.** `nodemailer` parses URLs with `url.parse()`,
  which can take the user name for the host and send it to a DNS server.
- **Every `nodemailer` error passes `withoutCredentials`, then `redactError`**, before it is logged, thrown or set as a
  cause: a server may quote the `AUTH` line or the message.
- **`withoutCredentials` keeps `responseCode`, `code` and `command`** (`KEPT_FIELDS`). The retry reads `responseCode`;
  without it a `5xx` refusal is retried.
- **Only `sendMail` is inside `SendPipeline`.** Rendering and attachment reads are not repeated.
- **`send()` uses `attachmentFile()`**, which returns the file the service already read as the caller. Reading `path`
  again would skip that check.

## Where a change reaches further

- `Transporter`, `SendPipeline`, `buildSendPipeline()` and `Options` are what subclasses in applications override or
  read (`docs/email-smtp-transport/04-extending-the-smtp-sender.md`); connections name the class `EmailSenderSmtp`.
