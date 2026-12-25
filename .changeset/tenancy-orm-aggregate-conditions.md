---
"@spinajs/tenancy-orm": patch
---

`whereIn()`, `whereNotIn()`, `whereBetween()` and `whereInSet()` on an aggregate column, and an aggregate condition class of an application, work inside a tenant. They were refused there with `InvalidArgument`.
