---
"@spinajs/email-smtp-transport": patch
---

An application logger passed as `options.logger` now receives nodemailer's lines with the credentials redacted, like the package's own log lines: echoed AUTH lines, OAuth2 tokens and client secret in nodemailer's token request and reply (including a rotated refresh token and an id token, which nodemailer printed whole), and the errors in its entries. `logger: true` (nodemailer's own console logger) is not redacted. Patch: only what an application's own logger receives changes, and only in redacted text.
