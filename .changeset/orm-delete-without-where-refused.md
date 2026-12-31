---
"@spinajs/orm": major
---

A delete without a condition is refused: `driver.del().from('sessions')` rejects with `InvalidArgument: delete of sessions has no where clause; add .where(true) to delete every row, or call truncate()`, as an update without one does. It deleted every row. The check runs when the statement compiles, on every engine, so it also covers `toDB()`, a delete with only `take(n)`, and a delete passed to `schema().createEvent()`. A condition added by a query middleware, such as a tenant filter, counts. `Model.destroy()` without keys keeps its own refusal (`OrmException`).

On a model with write capture (audit, history, a `WriteObserver`) an update or a delete without a condition is refused too. The capture added its own list of keys to the statement, and that list hid the missing `where()`.

A delete with `.accessible(principal)` as its only condition is now refused for a principal with full access, because full access adds no condition. For a principal with narrowed access it still deletes the rows they may reach. `Model.update(...).accessible(principal)` already behaves this way. `.where(true).accessible(principal)` serves both.

Migration: find code that empties a table on purpose, and say so.

- Before: `await driver.del().from('sessions');`
- After: `await driver.del().from('sessions').where(true);` or `await driver.truncate('sessions');`
