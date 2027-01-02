---
"@spinajs/custom-fields": minor
---

`CustomFieldDefinitions.of(entity)` refuses an entity that no model uses with `ResourceNotFound`, as `define()`, `change()` and `remove()` do. Before, it answered an empty set.
