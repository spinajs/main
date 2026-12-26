---
"@spinajs/orm-sql": patch
---

`explain()` on MySQL and PostgreSQL is sent again when its connection is lost, as other reads are, and no longer fails with
`WriteOutcomeUnknown`.
