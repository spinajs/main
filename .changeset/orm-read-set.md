---
"@spinajs/orm": minor
---

New read accessors for a query cache: `RawQueryStatement.Query` and `Bindings`, `GroupByStatement.Expression`, `SelectQueryBuilder.isMerged()`, and `RelationQuery` on every native relation (it moves from `ManyToManyRelation` to `NativeOrmRelation`).
