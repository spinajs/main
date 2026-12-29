---
"@spinajs/orm-mssql": patch
---

`schema().tableInfo()` on SQL Server returns the columns in the order of the table. The read had no `ORDER BY`, so the server was free to return them in any order; MySQL, PostgreSQL and SQLite already return table order.
