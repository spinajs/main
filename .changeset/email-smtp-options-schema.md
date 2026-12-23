---
"@spinajs/email-smtp-transport": patch
---

`EmailSenderSmtp` declares its `email.connections` options with `@OptionsSchema`: a bad `port`, `ssl`, `resilience` or nodemailer flag is refused with `InvalidConfiguration` naming the entry and the key, strings such as `'false'` are coerced, and an unknown key is logged. Code that builds a sender itself passes `checkOptions(EmailSenderSmtp, entry)`, since the resilience defaults now come from the schema.
