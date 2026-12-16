---
"@spinajs/orm": patch
---

`groupWhere()` again leaves a statement marked `RowFilter` beside the group it makes of the other conditions, so the recursive member of a CTE keeps a middleware's row filter on every level. The merge of #2102 kept its own `Scope` rule and dropped #2221's `RowFilter` rule.
