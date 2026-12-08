---
"@spinajs/orm": minor
---

`OrmDriver.CurrentTransaction` answers `undefined` while the transaction's `COMMIT` or `ROLLBACK` is in flight, on drivers that re-route late work (all but SQL Server). A caller in that window that opens a transaction when none is in scope (a `transactional` query middleware or row hook, the unit of work) now gets one of its own once the end settled; it used to see the ending transaction, open none, and run its statements one by one, each committed alone. `TransactionRequired` and `assertInTransaction()` refuse in that window. Late statements and nested `transaction()` calls still wait for the end, as before.

New `OrmDriver.TransactionInScope`: the transaction a statement issued now runs in or waits for, also while its end is in flight. The result cache, replica routing and native streaming read it, so a select issued in that window still skips them and runs on the primary after the end. On SQL Server a select from a continuation of an ended transaction no longer reads the result cache, a replica or a native cursor; it is refused like every late statement.
