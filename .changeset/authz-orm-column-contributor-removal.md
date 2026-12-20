---
"@spinajs/authz-orm": patch
---

Lane L's history contributor of ORM relation columns (`ColumnHistoryContributor`, unexported since the `./replay` subpath left) is removed. The relation columns of `@AccessResource` models replay from the history trail through `@spinajs/authz-replay`.
