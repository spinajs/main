---
"@spinajs/orm-history": major
---

`Model.history().of()`, `asOf()` and `forget()` (and `row.history()` of a row whose key is such a number) reject a JavaScript number outside the safe integer range with `HistoryConfigError`: it may be rounded, and its text named another row, so on PostgreSQL, PGlite and SQL Server they read, and `forget()` erased, the neighbour's history. Pass such a key as a string or a bigint. Keys up to `Number.MAX_SAFE_INTEGER`, strings and bigints are unchanged.
