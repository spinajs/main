---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
---

`Wrapper.Number(column)` reads a text column as a decimal number in `where()`, `whereIn()` and a `between` condition, so numbers stored as text, such as metadata values, compare by their value: `where(Wrapper.Number('Value'), '>', 10)`. Text that is no number does not fail the select: it compares as `NULL` on PostgreSQL and MSSQL, and as its numeric prefix or `0` on MySQL and SQLite. An exponent is no number on MSSQL, nor is one of more than three digits on PostgreSQL.
