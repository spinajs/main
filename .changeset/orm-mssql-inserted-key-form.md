---
"@spinajs/orm-mssql": patch
"@spinajs/orm": patch
---

On SQL Server a generated key whose column has a converter reaches the model converted once. `MsSqlServerResponseMapper.insertedKeys()` ran the converter's `fromDB`, and the ORM ran it again when `insert()`, `save()` or a link insert wrote the key onto the model, so a converter that gives another value the second time left the model with a wrong key.

The contract of `ServerResponseMapper.insertedKeys()` now says it: each value is as the database returned it, before the converter of its column, as the other drivers report it. An own mapper that converts the key has to stop, and code that calls `insertedKeys()` on a SQL Server connection gets the unconverted value of a column with a converter: an `@Int64()` key in a `bigint` column is the text the server sent.
