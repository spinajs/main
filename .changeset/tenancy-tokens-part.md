---
"@spinajs/tenancy": minor
---

New subpath `@spinajs/tenancy/tokens` (`@spinajs/authn` an optional peer): with it imported, deleting a tenant revokes every API token bound to it through `revokeTenant` of the registered `TokenService` (`DbTokenService` of `@spinajs/authn-token`). A token service that rejects `revokeTenant` stops the deletion at `part:tokens`.
