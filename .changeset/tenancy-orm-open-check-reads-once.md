---
"@spinajs/tenancy-orm": patch
---

Opening a tenant's connection reads the tenant row once, past the registry cache, and the tables of the tenant's schema once; it read the row up to three times and the tables twice. Nothing is kept from one open to the next. The tenant's schema now comes from that row instead of the registry cache, and a tenant missing from the tenant table is refused with reason `unknown` (it was `inactive`).
