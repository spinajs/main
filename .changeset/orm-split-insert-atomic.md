---
"@spinajs/orm": patch
---

A multi-row insert that is split into several statements (over the driver's `MaxBindings` or `MaxInsertRows`) is one unit inside the caller's transaction too: its statements run in a savepoint, so when a later one fails none of the insert's rows stay, also when the caller catches the error and commits. Before, the rows of the statements that had run stayed in the caller's transaction and were committed with it (MySQL, MSSQL, SQLite), and no write hook heard of them; on PostgreSQL the failure aborted the caller's transaction, so its next statement failed and the commit was refused. The error is the same. An insert that fits one statement sends no savepoint. Inside a transaction a split insert now holds the transaction's other statements until it ends.
