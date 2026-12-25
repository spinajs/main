---
"@spinajs/orm-sqlite": major
"@spinajs/orm-sql": minor
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

`bindings` of an error that a SQLite statement threw (`OrmException`, `ConstraintViolation`) is the array of the values, as with the other drivers. Before, it was one text with the values joined by commas, so `['a,b']` and `['a', 'b']` looked the same. Migration: code that reads `err.bindings` as a string uses `err.bindings.join(',')`.

`SqlDriver` has a protected getter `ErrorContext`: the host, the user and the name of the connection, for the errors of a driver.
