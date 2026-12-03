---
"@spinajs/orm": minor
---

A savepoint that holds its level's turn longer than `db.Transaction.TurnWarnMs` (default 30 000 ms, `0` off) while statements or savepoints of the transaction wait for it logs one warning on the driver's log, naming the connection, the level's depth and how many wait. It points at a savepoint callback that awaits work of its enclosing transaction, which never ends. Nothing fails. A misspelt key under `db.Transaction` is refused by the configuration.
