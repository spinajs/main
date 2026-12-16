---
"@spinajs/tenancy-http": minor
---

`GET /tenants/:tenant` passes on `tenant:enter` or `tenant:read` at the tenant, so a platform operator who holds `tenant:read` at the global scope reads any one tenant, settings included, without being its member.
