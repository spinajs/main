---
"@spinajs/email": patch
"@spinajs/email-verification": patch
"@spinajs/session-provider-redis": patch
"@spinajs/log-source-graphana-loki": patch
---

A password or key that cannot be loaded is refused in `email.connections[].password`, `authn.session.redis.password`, `emailVerification.redis.password`, `emailVerification.http.providers[].headers` and the `auth.password` of a `GraphanaLogTarget`. When the value is still a reference such as `aws-secrets://prod/smtp#password`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key. A value that itself begins like `name://` is refused too; a header may still hold an `http://` or `https://` address.
