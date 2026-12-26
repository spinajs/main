---
"@spinajs/orm-mssql": major
---

`string()` in a migration declares `NVARCHAR(n)` on SQL Server, `NVARCHAR(MAX)` above 4000 characters. It declared
`VARCHAR(n)`, which stores `Łukasz 東京` as `Lukasz ??`.

Existing columns stay `VARCHAR` until a migration changes them with `table.string('Name', 64).modify()`. Change a column
before you add a foreign key to it from a new table: SQL Server refuses one between `VARCHAR` and `NVARCHAR`. A column with
an index needs the index dropped first and created again after. An index key holds half as many characters: 450 in a
clustered key, 850 in another index.
