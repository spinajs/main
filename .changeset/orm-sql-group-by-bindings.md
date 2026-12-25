---
"@spinajs/orm-sql": patch
---

`groupBy()` with a `RawQuery` that has parameters sends their values: the statement had the placeholders without them and failed.
