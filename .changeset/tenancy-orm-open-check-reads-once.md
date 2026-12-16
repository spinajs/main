---
"@spinajs/tenancy-orm": patch
---

Opening a tenant's connection reads the tenant row once, past the registry cache, and the tables of the tenant's schema once; it read the row up to three times and the tables twice. The checks and their refusals are unchanged, and nothing is kept from one open to the next.
