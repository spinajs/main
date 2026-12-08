---
"@spinajs/orm": patch
---

`OrmDriver.CurrentTransaction` answers `undefined` while the transaction's `COMMIT` or `ROLLBACK` is in flight, on drivers that re-route late work (all but SQL Server). A caller in that window that opens a transaction when none is in scope (a `transactional` query middleware or row hook, the unit of work) now gets one of its own once the end settled; it used to see the ending transaction, open none, and run its statements one by one, each committed alone. `TransactionRequired` and `assertInTransaction()` refuse in that window. Late statements and nested `transaction()` calls still wait for the end, as before.
