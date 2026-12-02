---
"@spinajs/orm": patch
---

Inside a transaction the write capture reads the written rows with a locking read, so on MySQL it opens no REPEATABLE READ snapshot before the statement's observers run. Before, the after-read of an update, a delete or a plain insert was a plain read: on MySQL it fixed the transaction's snapshot there, and what other sessions committed afterwards stayed invisible to the transaction, also after it waited for their lock. The rows are the statement's own and already locked by it, so the read waits for nothing; the number of statements is unchanged, and outside a transaction, on SQLite and on MSSQL the statements are byte-identical.
