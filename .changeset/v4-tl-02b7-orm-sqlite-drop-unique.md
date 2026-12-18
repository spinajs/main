---
"@spinajs/orm-sqlite": minor
---

`alterTable(table, (t) => t.dropUnique(columns))` works on SQLite: a `CREATE UNIQUE INDEX` is dropped with `DROP INDEX`, and a column or table `UNIQUE` by rebuilding the table without it; partial indexes never match. `schemaChangeTransaction(run)` turns `PRAGMA foreign_keys` off around the change (outside a transaction only, read back after), checks `PRAGMA foreign_key_check` before the commit and turns the pragma back on, so a migration can rebuild a referenced table in one call. It does so through the new `SqliteOrmDriver.transactionWithoutForeignKeys(run)`, which switches the pragma inside the transaction's own turn, so no other work on the connection runs with foreign keys off. The rebuild behind `.modify()` is now the public `SqliteOrmDriver.rebuildTable(table, transform)`; when its rename fails on a view or a trigger of another table that names the table, it throws `NotSupported` naming them, with SQLite's error as the cause.
