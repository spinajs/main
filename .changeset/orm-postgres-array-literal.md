---
"@spinajs/orm-postgres": patch
"@spinajs/orm-sql": patch
---

A `whereIn()` / `whereNotIn()` list of more than 1000 values inside a view body or a `CREATE POLICY` no longer throws at compile. `PostgresLiteralQuoter` writes the array PostgreSQL binds for such a list as one untyped array literal (`'{"a","b"}'`, every element double-quoted with `"` and `\` escaped), so PostgreSQL takes the element type from the column as it does for the bound array, and the list works against `uuid` and enum columns. Nested arrays and object elements are still refused. `SqlLiteralQuoter` gains a protected `dateText()`, the unquoted text of a date, which `quoteDate()` now quotes.
