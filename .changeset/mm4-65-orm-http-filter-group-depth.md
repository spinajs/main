---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#791): `@FilterGroupDepth(n)` lets a model's filter schema nest groups up to `MAX_FILTER_GROUP_DEPTH` (4) levels instead of one, and `filterSchemaFor(columns, model?, maxDepth?)` builds the same schema from a column list.
