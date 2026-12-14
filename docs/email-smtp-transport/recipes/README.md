# email-smtp-transport recipes

Task-first guides to what is specific to SMTP: TLS to a provider and a local catch-all in development, OAuth2 sign-in for Microsoft 365 and Google, and pooled bulk sending with a rate limit. Templates, background sending and test setups are in the [`@spinajs/email` recipes](../../email/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Send through a mail provider over TLS](01-send-through-a-provider-over-tls.md) | You connect to a hosted SMTP service or relay with a password, and want a catch-all such as Mailpit in development |
| [Sign in to Microsoft 365 or Google with OAuth2](02-sign-in-with-oauth2.md) | The mailbox must not use a password, or the provider requires OAuth2 for SMTP |
| [Send bulk mail through a connection pool with a rate limit](03-send-bulk-mail-through-a-pool.md) | A batch of hundreds of mails must reuse connections and stay under the provider's send limit |
