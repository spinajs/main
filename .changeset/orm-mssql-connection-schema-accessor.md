---
"@spinajs/orm-mssql": patch
---

The driver reads `Options.Schema` in one place (`connectionSchema()`): table names, aliases, `sp_rename` and the index and foreign-key reads no longer cast it each on their own. A non-string `Options.Schema` now counts as none instead of reaching the SQL; a string or no value behaves as before.
