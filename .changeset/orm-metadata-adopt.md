---
"@spinajs/orm": patch
---

A metadata key written through an unpopulated relation that the database already holds is updated in place instead of upserted, so `update()` and `sync()` work inside a tenant of `@spinajs/tenancy-orm` when the metadata model is a tenant model.
