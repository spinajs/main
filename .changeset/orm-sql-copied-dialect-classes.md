---
"@spinajs/orm-sqlite": major
"@spinajs/orm-postgres": major
"@spinajs/orm-mssql": patch
"@spinajs/orm-mysql": patch
---

The drivers no longer have classes that write the same SQL as the shared class of `@spinajs/orm-sql`. `SqliteOrderByCompiler` (`@spinajs/orm-sqlite`) and `PostgresJsonValueConverter` (`@spinajs/orm-postgres`) are removed; the compiled SQL and the converted values stay the same. Migration: a class that extends `SqliteOrderByCompiler` extends `SqlOrderByQueryCompiler` from `@spinajs/orm-sql` instead, with the same `_builder` and `Quoter`; a class that extends `PostgresJsonValueConverter` extends `JsonValueConverter` from `@spinajs/orm`.
