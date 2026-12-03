---
"@spinajs/orm": minor
---

`readSet(query, options?)` describes what a select reads: per table `row` (a primary key lookup), `part` (a top-level `AND` equality or `IN` term) or `any`, and `opaque` when the select holds a raw fragment, a sub-select, a CTE, a lazy statement, a `@Query` or `@Virtual` relation, or a class it does not know. `tagValue()` and `rowTagKey()` give a value and a key the one text a cache tag uses; a string is folded (trailing whitespace removed, lower case, one form for a uuid), so a read and a write that spell a value differently on a case-insensitive column still meet. New read accessors: `RawQueryStatement.Query` and `Bindings`, `GroupByStatement.Expression`, `WhereQueryStatement.Not`, `SelectQueryBuilder.isMerged()`, and `RelationQuery` on every native relation.
