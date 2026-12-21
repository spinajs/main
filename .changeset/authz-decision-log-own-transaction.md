---
"@spinajs/authz-orm": patch
---

`DbDecisionLog` no longer loses the denials of other requests when a check runs inside a transaction that rolls back. With `authz-audit: default` the log shares the application's connection, and a batch flushed in the async context of such a check joined that transaction, so the rollback removed every record of the batch, with nothing logged. The insert now runs outside the open transaction; on SQLite and PGlite, which serve one transaction at a time, it is written once that transaction has ended. `DbDecisionAudit` does the same for every record but `admin`, which still goes away with the change it records.

`DbDecisionLogReader.list()` escapes and cuts its `principal`, `permission`, `domain` and `afterId` filters as the log stores them, so a principal with a NUL character finds its rows on PostgreSQL, and `summary()` names each permission as it was, not in its stored form.
