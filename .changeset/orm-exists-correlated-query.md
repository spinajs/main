---
"@spinajs/orm": patch
---

`whereExist()` and `whereNotExists()` on a relation build their correlated sub-query in one place for all three relation types. The SQL is the same.
