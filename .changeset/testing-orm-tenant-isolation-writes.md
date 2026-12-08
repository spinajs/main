---
"@spinajs/testing-orm": minor
---

`tenantIsolation()` runs writes too: `update`, `update-or`, `delete`, `insert`, `insert-foreign-tenant`, `upsert`, `model-less-update` and `model-less-delete`, and fails when one changes, deletes or adds a row of the other tenant. A written value is copied from a row of the tenant, so no generator per column type is needed.
