---
'@spinajs/session-provider-db': patch
---

Ending the sessions of a user or a tenant compares the ids exactly on every database. Before, on MySQL, MariaDB and SQL Server it could also end sessions of a user or tenant with a similar id, because the default collation of these databases takes some different texts for equal. The query scope `ofSubject()` of `DbSession` compares exactly too. No migration is needed, and the queries use the same indexes as before.
