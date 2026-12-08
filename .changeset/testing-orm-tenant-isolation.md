---
"@spinajs/testing-orm": minor
---

`tenantIsolation()` (`@spinajs/testing-orm/tenancy`): a fast-check property that runs random reads and writes inside one tenant and fails when one returns or changes a row of another tenant, or when a key lookup returns a different set of the tenant's own rows than its keys name. An operation that throws is reported as refused. Depends on `@spinajs/tenancy` and `fast-check`.
