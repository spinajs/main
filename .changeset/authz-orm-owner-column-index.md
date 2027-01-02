---
"@spinajs/authz-orm": major
"@spinajs/authz-rbac": patch
---

Lists filtered by an owner, self or `@Relation` column can use the index of that column.

**Breaking** only for code that builds a `PlanRow` by hand: it has a new member `idIn(where, column, ids)`. A plan term gets the row from `planRow()` and calls `row.idIn()` in place of `whereIn(Wrapper.Text(column), ids)`.
