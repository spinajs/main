---
"@spinajs/orm-mysql": major
---

The table reader reports a column default that is an expression (`CURRENT_TIMESTAMP(3)`, `uuid()`) as a `RawQuery`, as on the other engines. A new model leaves such a column unset and the database fills it. The model got the text of the expression as its value before: an insert into a datetime column failed, and a text column stored the text `uuid()`. `migrate-diff` writes the expression back when it modifies the column; write the default by hand when a string inside the expression has non-ASCII characters, because MySQL does not report those correctly.

This changes code that reads `DefaultValue` of a column descriptor, or calls `parseColumnDefault()`, on MySQL: check for `instanceof RawQuery` and read its `Query` (`(uuid())`, in parentheses) where you compared the text. Code that reads such a property of a new model before the insert gets `undefined`; read it after `refresh()`. Rows that already store the text of an expression are not changed: find them with `WHERE Code = 'uuid()'` and correct them. On MySQL 5.7 and MariaDB only `CURRENT_TIMESTAMP` of a `DATETIME` or `TIMESTAMP` column is recognised.
