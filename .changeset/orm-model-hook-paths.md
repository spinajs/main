---
"@spinajs/orm": minor
---

Model hooks on every path that writes or loads an instance: `Model.insert()` runs the insert hooks of each instance it writes (all before hooks, the statement, all after hooks, with the keys backfilled), `save()` runs the insert and update hooks of the rows it writes inside its transaction, and every select that hydrates models runs `afterLoad`. `Model.insert()` with an instance that has hooks executes the statement itself; awaiting it resolves to the same result as before.
