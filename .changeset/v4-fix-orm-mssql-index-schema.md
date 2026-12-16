---
'@spinajs/orm-mssql': patch
---

`driver.index()` names the table in the connection's `Options.Schema` (`CREATE UNIQUE INDEX [ix] ON [app].[t] ...`, `DROP INDEX [ix] ON [app].[t]`). It used to name the table bare, so the index was created on, or dropped from, the table of the login's default schema while queries read `[app].[t]`.
