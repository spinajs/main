---
"@spinajs/orm": patch
---

A select builder compiled into a schema statement (a view body, an event action, the filter of a deep table clone) now goes through `QueryExtension.onMerge` when the statement compiles, and so does every select embedded in it (`whereIn()`, `whereExist()`, groups, joins). An extension can refuse it there; `@spinajs/authz-orm` refuses a select that carries `.accessible()` or `.within()`, marks that were silently dropped before. An event action that is an update or a delete goes through `onMerge` itself, and so does every select in its conditions.
