---
"@spinajs/eslint-plugin-authz": patch
---

`require-accessible` reports a query of an `@AccessResource` model that reaches `stream()`, `paginate()`, `catch()` or `finally()` without `.accessible()`, `.unscoped()` or `runAs(SYSTEM, ...)`: these run the query as `first()` does, and were not reported.
