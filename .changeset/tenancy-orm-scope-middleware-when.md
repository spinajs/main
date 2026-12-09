---
"@spinajs/tenancy-orm": patch
---

`TenantScopeMiddleware` is registered with `when: forQueries({ methods: [SELECT, INSERT, UPDATE, DELETE, TRUNCATE] })`: schema builders other than truncate, `schema().raw()` and `executeSql()` no longer list it. It still has no model or table filter, so every select, insert, update, delete and truncate, with or without a model, keeps it. A subclass registered with `DI.register(MyMiddleware).as(QueryMiddleware)` does not inherit the condition; its hook still skips the builders that are not statements.
