---
"@spinajs/orm-sql": patch
---

`SqlJoinStatement` asks a new protected `qualifiedTable(driver, table)` for the text of the source and the joined table. The default writes what the statement wrote before (`tableQualifier(driver)`, then the table), so MySQL, SQLite and PostgreSQL compile the same joins as before. A dialect whose qualified name has more parts overrides it.
