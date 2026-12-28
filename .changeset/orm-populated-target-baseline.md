---
"@spinajs/orm": patch
---

`save()` of a model loaded with `populate()` of a `@BelongsTo` no longer inserts the related row again. The related model of the query counts as loaded (`IsNew` is `false`), so an unchanged one is not written, a changed one is updated, and a row removed from a list populated on it is handled by its orphan policy. Before, the save failed with `UniqueViolation`.
