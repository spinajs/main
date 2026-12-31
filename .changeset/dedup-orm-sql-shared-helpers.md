---
"@spinajs/orm-sql": patch
---

`SqlLiteralQuoter` doubles quotes through the exported `escapeStringLiteral` instead of its own copy of the replace; the SQL text is unchanged.
