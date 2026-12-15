---
"@spinajs/manifest": patch
---

`manifest:diff` reports a change of `tenancyDefaults` (the `tenancy.orm` values `spinajs build` recorded) as one `tenancy defaults` row in the `tenancy` section. It is breaking when the isolation or the column that applies to tenant models stating none changes (absent counts as `row` and `tenant_id`) and the head has such a model, because its tables or its filter column move. An `rls` change is not breaking.
