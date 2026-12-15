---
"@spinajs/tenancy": minor
---

New subpath `@spinajs/tenancy/sessions`: `TenantSessionsPart` ends every session bound to a tenant when the tenant is deleted (`@spinajs/authn-session` an optional peer). With `@spinajs/tenancy/sessions` imported, deleting a tenant ends every session bound to it.
