---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#778): filters take the operators `nlike`, `nb-like` and `ne-like` (text that does not contain, end with or begin with the value; a null column matches neither form) and `empty` / `nempty` (null or `''`, and the rest), and a filter group with `"not": true` keeps the rows its conditions do not match.
