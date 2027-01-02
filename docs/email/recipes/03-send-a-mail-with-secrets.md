# Send a mail that carries a token or code

List the secret values of a mail in `redact`. The recipient gets the full mail, but the values never reach a queue, the `EmailSent` event, a log line, a metric span or a thrown error: each is replaced by `[redacted]`. The built-in password reset and invite mails work this way, and you can rebrand them from config.

## When to use

- One-time sign-in codes, magic links, email confirmation links, API keys, invitation tokens.
- Changing the subject, template or sender of the password reset and invite mails that `@spinajs/authn-local` sends.

## What you need

- Packages: `@spinajs/email`, a mail transport such as `@spinajs/email-smtp-transport`
- A working `send()` setup, see [Send a templated email with attachments](01-send-a-templated-email.md).

## Steps

1. Put the secret into `text` or `model`, never into `subject`, and list every form of it in `redact`: the code itself and each link that embeds it.
2. Send with `send()`. A mail with `redact` values cannot be queued.

```ts sample
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export async function sendMagicLink(address: string, token: string): Promise<void> {
  const link = `https://app.acme.com/sign-in?token=${encodeURIComponent(token)}`;
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'main',
    to: [address],
    subject: 'Your sign-in link',
    template: 'magic-link.mjml',
    model: { Link: link, ExpiresInMinutes: 15 },
    tag: 'sign-in',
    redact: [token, link],
  });
}
```

3. If your own code wraps the error, redact its message too. `redactError()` replaces each value, raw and URI-encoded. Leave out the original as `cause`: its stack and fields may hold the secret.

```ts sample
import { errorMessage, IOFail } from '@spinajs/exceptions';
import { emailSend } from '@spinajs/email';
import { redactError } from '@spinajs/util';

export async function sendApiKey(address: string, apiKey: string): Promise<void> {
  const secrets = [apiKey];
  try {
    await emailSend({ connection: 'main', to: [address], subject: 'Your new API key', text: `Key: ${apiKey}`, redact: secrets });
  } catch (err) {
    throw new IOFail(`The API key mail was not sent: ${errorMessage(redactError(err, secrets))}`);
  }
}
```

## How it works

- `sendDeferred()` refuses a mail with a non-empty `redact` value (`InvalidOperation`), so the secret is never written to a broker or an outbox table.
- `send()` hands the transport the full mail. A transport error is passed through `redactError(err, email.redact)` inside the `email.send` span, so the span, the error log and the rejected promise carry a new `Error` with the same name, a redacted message and no cause.
- `EmailSent` leaves out `Model` and `Content` for such a mail.
- `EmailSenderSmtp` passes `redact` to `Templates.render()`, so a render error is redacted too.
- Values are replaced longest first, so a link is replaced whole before the token inside it.

Details: [Secret redaction](../07-secret-redaction.md).

## Variations

- **Rebrand the password mails.** `EmailPasswordMailer` sends the reset, invite, verify, sign-in code, account-exists and address change mails of `@spinajs/authn-local` with this redaction. `@spinajs/users` registers it. Change each mail from config; a `template` must be an `.mjml` file:

```ts sample
const config = {
  email: {
    password: {
      connection: 'transactional',
      from: 'Acme Security <security@acme.com>',
      appName: 'Acme',
      attachments: [{ name: 'logo.png', path: 'brand/logo.png', cid: 'logo' }],
      reset: { subject: 'Reset your Acme password', template: 'acme/reset.mjml' },
      invite: { subject: 'Welcome to Acme', template: { file: 'invite.mjml', fs: 'mail-templates' } },
    },
  },
};

export default config;
```

Start from the built-in files in the package's `lib/templates/authn/`; they read `ActionUrl`, `ExpiresInMinutes`, `AppName` and the other values listed in [Password mails](../08-password-mailer.md#template-model).

- **Add values to every password mail.** Subclass `EmailPasswordMailer`, override `compose()` and call `super.compose()`, which keeps the redaction list:

```ts sample
import { EmailPasswordMailer, IEmail, IPasswordMail } from '@spinajs/email';

export class SupportedPasswordMailer extends EmailPasswordMailer {
  protected compose(mail: IPasswordMail, address: string, link: string, secrets: readonly string[]): IEmail {
    const email = super.compose(mail, address, link, secrets);

    return { ...email, replyTo: 'support@acme.com', model: { ...email.model, SupportPhone: '+48 22 100 20 30' } };
  }
}
```

Register it under authn-local's token before the users bootstrapper runs: `DI.register(SupportedPasswordMailer).as(PasswordMailer)`.

- **Need it in the background anyway?** Queue a job of your own that holds no secret and issue the secret when the job runs. `@spinajs/authn-local` does this with `authn.local.mail.delivery: 'QueueAuthnMailDispatcher'`, see [Mail delivery](../../authn-local/13-mail-delivery.md).

## Pitfalls

- **Only `model`, `text` and errors are covered.** `subject`, `to`, `tag` and `emailId` are logged and copied into events as they are.
- **List the link as well as the token.** The link may carry the token encoded differently; `redact` matches exact strings, raw and URI-encoded.
- **Empty strings do not count.** `redact: ['']` is no secret, and the mail can be queued.
- **Keep nodemailer's `debug` option off** on connections that send these mails: it logs whole message bodies, unredacted.

## See also

- [Secret redaction](../07-secret-redaction.md)
- [Password mails](../08-password-mailer.md)
- [Send email in the background](02-send-in-the-background.md)
