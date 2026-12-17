---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#778): Breaking: a filter group with `"not": true`, which v4 accepted and ignored, now keeps the rows its conditions do not match; filters also take the operators `nlike`, `nb-like` and `ne-like` (text that does not contain, end with or begin with the value; a null column of the model's own table matches neither form) and `empty` / `nempty` (null or `''`, and the rest), also on a relation column, and a negated condition on a relation column keeps the rows without a related row.
