---
"@spinajs/authn-oidc": patch
---

The `entra` preset stores the subject `<tid>:<oid>`, needs the `profile` scope, and refuses a token whose `tid` is not the configured tenant.
