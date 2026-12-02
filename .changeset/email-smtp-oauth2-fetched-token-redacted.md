---
"@spinajs/email-smtp-transport": patch
---

An OAuth2 access token that nodemailer fetches after `resolve()` (with a refresh token or a service account: at verify, at the first send and after each expiry, for each pooled connection with a pool), or that a `provisionCallback` supplies, is redacted from the package's errors and log lines by its shape: the `AUTH XOAUTH2` argument of the configured user, with or without padding, and a quoted `Bearer <token>`. Patch: only the text of an error that held a fetched token changes; no configuration is refused.
