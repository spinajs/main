---
"@spinajs/privacy": patch
---

`erase()` and `export()` wait for tenancy-orm to read the columns of schema-mode models before they read the plan, so the first call of a fresh process is no longer blocked by "unknown-nullability" on a nullable key of such a model. When no active tenant has a schema to read them from, the refusal names the models whose columns were not read. `PersonalDataScope` gains `ready()`, resolved by default.
