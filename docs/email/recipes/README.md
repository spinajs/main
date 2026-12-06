# email recipes

Task-first guides to `@spinajs/email`: templated mail with attachments, background sending with retries, mail that carries secrets, safe development and test setups, and transports for other providers. SMTP details live in [`@spinajs/email-smtp-transport`](../../email-smtp-transport/README.md), address checks in [`@spinajs/email-verification`](../../email-verification/README.md).

| Recipe | Use it when |
| --- | --- |
| [Send a templated email with attachments](01-send-a-templated-email.md) | A request or job sends an HTML mail now, with files attached |
| [Send email in the background](02-send-in-the-background.md) | The caller should not wait for SMTP, a mail goes out later, or lost mail must raise an alert |
| [Send a mail that carries a token or code](03-send-a-mail-with-secrets.md) | A mail holds a sign-in code, a link with a token or an API key, or you rebrand the password reset mails |
| [Keep development and test mail away from real inboxes](04-keep-mail-away-from-real-inboxes.md) | Staging, local runs and tests must not mail real people |
| [Write a transport for another mail provider](05-write-a-transport.md) | Mail goes out through an HTTP API or anything other than SMTP |
