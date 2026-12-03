---
"@spinajs/queue-amqp-transport": patch
---

A second `resolve()` on an AMQP connection no longer opens a second connection. Before, it did, and `dispose()` closed only the latest one: the earlier connection stayed open with its own consumers, so the broker split deliveries between them, and it kept the process alive. Now, while the connection is open, opening, or waiting to reconnect, a second `resolve()` returns the first call's outcome: the pending promise to a concurrent caller, a resolved one once connected, also while the connection is down. After a failed first connect, a `resolve()` still tries again with a new connection.
