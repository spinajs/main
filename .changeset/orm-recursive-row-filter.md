---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
---

`IQueryStatement.RowFilter`: a query middleware marks a condition it added as one every row of the statement must meet. The recursive member of a recursive CTE (`withRecursive()`, a `@Recursive()` populate) keeps a top-level statement marked so, beside the soft-delete and archive filters; the caller's other conditions still pick the anchor rows only. `clone()` of a select keeps the mark, and `groupWhere()` leaves a marked statement beside its group.
