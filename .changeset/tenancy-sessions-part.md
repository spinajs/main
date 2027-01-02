---
"@spinajs/tenancy": minor
---

New subpath `@spinajs/tenancy/sessions` (`@spinajs/authn` an optional peer): with it imported, deleting a tenant ends every session bound to it through `revokeTenant` of the registered `SessionIssuer` (`DefaultSessionIssuer` of `@spinajs/authn-session`). An issuer that rejects `revokeTenant` stops the deletion at `part:sessions`.
