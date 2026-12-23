---
"@spinajs/authn-local": patch
---

`authn.local` is checked by the configuration schema only: the password policy and the expiration job no longer re-check `policy.minLength` and `expiration.maxAgeDays`, and `pepper.previous` defaults to `[]` in the schema.
