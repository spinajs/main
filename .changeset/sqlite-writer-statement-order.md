---
"@spinajs/orm-sqlite": patch
---

Statements sent together on a SQLite connection's writer handle (for example two inserts under `Promise.all` in one transaction) now always run in the order they were sent. Before, `sqlite3` ran them on several threads and sometimes swapped them, so rows could get their auto-increment keys in the wrong order.
