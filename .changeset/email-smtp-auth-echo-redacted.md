---
"@spinajs/email-smtp-transport": patch
---

Security fix: a server whose authentication error quotes the client's `AUTH` line put the base64 of the credentials (`AUTH PLAIN`) or of the password (`AUTH LOGIN`) into the nodemailer error's message and SMTP response. The package logged that error at `error`, set it as the cause of `UnexpectedServerError` in `resolve()`, and rethrew it from `send()`. Now, when the password or one of those base64 forms occurs in an error's message or response, the logged and thrown error is a copy of the same name with the forms replaced by `[redacted]`, keeping `code`, `command` and `responseCode`, so the send retry is unchanged. Every other error passes on unchanged. Patch: no configuration changes and no error class or code changes; only the text of an error that held a credential.
