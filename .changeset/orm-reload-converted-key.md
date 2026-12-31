---
"@spinajs/orm": patch
---

`save({ reload: true })` finds the stored row of a model whose key goes through a converter, such as a binary `@Uuid()` key. It took the row for deleted: the save failed with `UniqueViolation`, or with `OptimisticLockError` for a `@Version()` model.
