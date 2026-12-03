---
"@spinajs/orm": major
---

An update or a delete narrowed by a sub-select (`whereIn(column, select)`, `whereExist(select)`, at any depth) whose own where holds only groups that added no condition rejects with `InvalidArgument`. The sub-select read every row of its table, so the write reached every row it matched: every row of the table, or of the tenant in tenancy row mode. Under `whereNot()`, `NOT IN` or `NOT EXISTS`, an empty group anywhere in the sub-select's where is refused too. A sub-select without `where()` still runs; selects are not checked.

`ExistsQueryStatement` and `InQueryStatement` get a public read-only `Not` getter (true for `NOT EXISTS` / `NOT IN`), like `InStatement.Not` and `WhereQueryStatement.Not`.
