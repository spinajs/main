---
"@spinajs/orm": minor
---

When statements or savepoints of a transaction have waited `db.Transaction.TurnWarnMs` (default 30 000 ms, `0` off) for a savepoint that holds its level's turn, the driver logs one warning, naming the connection, the level's depth, how long the work waited and how many wait. It points at a savepoint callback that awaits work of its enclosing transaction, which never ends. Nothing fails. A misspelt key under `db.Transaction` is refused by the configuration.
