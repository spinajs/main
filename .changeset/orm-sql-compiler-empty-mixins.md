---
"@spinajs/orm-sql": patch
---

The query compilers no longer mix in the abstract `TableAliasCompiler`, which has no code to add; the SQL is the same.
