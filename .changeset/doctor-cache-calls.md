---
"@spinajs/compiler": minor
"@spinajs/cache-orm": patch
---

`.cache()` carries the compiler marker `@spinajs cache-query`. `spinajs build` reports `CACHE005` (warning) for a `.cache()` call that will throw at run time: on an `.accessible()` statement, on a model that is not `@Cacheable`, without `tags` on a statement with raw SQL or a sub-select, or inside a populate or join callback whose query is merged into its parent. `spinajs doctor` repeats the findings of the app and of the packages `spinajs.doctor.ownPackages` names.
