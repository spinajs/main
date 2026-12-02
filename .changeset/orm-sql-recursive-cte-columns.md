---
"@spinajs/orm-sql": patch
---

A recursive query with no selected column (`withRecursive()` without `columns()`, or a `@Recursive()` populate of a model whose table was not reflected) compiled `recursive_cte()`, a syntax error on every server; it now writes no column list and the recursive member selects only the recursing table's columns.
