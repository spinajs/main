---
"@spinajs/email-verification-orm": patch
---

The migration and the store read `emailVerification.orm.connection` as the schema defaults it, without a second fallback; reading it before the configuration resolves throws `InvalidOperation`.
