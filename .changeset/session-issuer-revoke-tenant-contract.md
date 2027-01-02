---
"@spinajs/authn": major
"@spinajs/authn-testing": minor
"@spinajs/tenancy": major
---

`revokeTenant(tenant)` is an abstract method of `SessionIssuer`. Until now only `DefaultSessionIssuer` had it, and the deletion of a tenant always asked that class, also when an app had registered another issuer.

A `SessionIssuer` of your own that does not extend `DefaultSessionIssuer` must add the method: it ends every session bound to the tenant and returns the count. Reject when your sessions are not bound to one, so that the deletion of a tenant stops.

`@spinajs/tenancy/sessions` asks the registered `SessionIssuer` and does not load `@spinajs/authn-session` any more: an app that relied on that import for its sessions imports the package itself.
