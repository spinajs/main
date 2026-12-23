# @spinajs/email

For editing this package. Behaviour and API: [docs/email/README.md](../../docs/email/README.md). A mistake here sends a
mail twice, sends test mail to customers, or puts a password reset link into a log or a queue.

## Test

From `packages/email`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/redirect.test.ts --grep "<name>" --bail`.

- `test/email.test.ts` needs a real SMTP server and a STOMP broker: leave it out. `test/capture.ts` has a sender that
  records mails, for tests without either.
- `npm run build` in this package deletes `lib/templates` and does not copy it back. The root script `copy-static` does;
  without it the password mails have no template.

## Invariants

- **Nothing after a successful transport call may throw** in `DefaultEmailService.send()`: the queue would retry the job
  and the mail would go out twice. A failed `EmailSent` emit is logged only.
- **`send()` never changes the mail it gets.** `readAttachments` and the redirect return copies, because a retried job
  sends the same object again.
- **Only the transport sees the redirected copy.** Its subject names the real recipients, so logs and events use the
  original mail.
- **`redactError` runs inside the `Perf.measure` callback**: a failed span hands its error to every sink.
- **A mail with `redact` values is never queued** (`hasSecrets` in `sendDeferred`), and `EmailSent` leaves out its model
  and text.
- **`attachment.file` is set by the service only.** A value from the caller is dropped; it could name any local file.
- **`EmailSendFailed` is emitted only when `ctx.isFinal`**, and carries no model, text or stack.
- **No runtime import of `@spinajs/authn-local`**: importing it switches on password login in every app that sends mail.
  `IPasswordMail` copies its contract; `test/sr-09.test.ts` stops compiling when the two differ.
- **The schema module is imported from `interfaces.ts`**: `email-server` loads the job files after boot, when no
  bootstrapper of this package has run.

## Where a change reaches further

- **`EmailSend` is stored data.** Its class name and fields sit in broker messages: a renamed field loses the value of
  mails that are already queued. A new `IEmail` field must be JSON-safe.
- **`packages/electron` declares its own copy of `IEmail`** and `IEmailAttachement`: a new field goes there too.
- **A new password mail purpose** needs `PasswordMailPurpose`, `DEFAULT_SUBJECTS`, `BUILTIN_TEMPLATES`, a file in
  `src/templates/authn/`, the package config, the schema and the tables in `docs/email/08-password-mailer.md`.
