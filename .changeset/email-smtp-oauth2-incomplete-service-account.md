---
"@spinajs/email-smtp-transport": patch
---

An OAuth2 service account (`serviceClient`) without `privateKey` or `user` (with `pool: true` also without `user` and `service`), which made nodemailer throw an unhandled `error` event and end the process, is refused at `resolve()` with `InvalidArgument`. Patch: every refused configuration ended the process; what an application sees now is a rejected `resolve()` naming the missing fields, and no configuration that resolved before is refused.
