---
"@spinajs/compiler": patch
---

A raw-SQL row reads a `text` column whose property is a list (`@Set()`) as `string` on every dialect: the driver returns the stored, comma-joined text. It was `unknown` (on SQLite and MSSQL since the previous release, on MySQL and PostgreSQL before too).
