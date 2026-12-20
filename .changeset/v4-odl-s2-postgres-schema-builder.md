---
'@spinajs/orm-postgres': minor
---

`driver.schema().createSchema(name)` without `.comment()` creates the schema alone; with a comment it creates and comments it in one transaction as before.
