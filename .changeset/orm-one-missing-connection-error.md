---
"@spinajs/orm": major
---

A model whose `@Connection` names no configured connection gives one error, `OrmConnectionMissing` (an `OrmException` with the name in `connection`): `<Model>: no ORM connection answers to "<name>"; add it to db.Connections or map it in db.Aliases`. The static `driver()`, `fill()` and `populate()` of a relation to one threw `Error`, `populate()` of a many-to-many threw `InvalidOperation`, `save()` threw a plain `OrmException`, and `driver()` of an instance returned `undefined`. Before the `Orm` has resolved the same calls throw `OrmNotResolved`.

Migration: catch `OrmConnectionMissing` where code catches `InvalidOperation` or compares the message, and do not test the result of `model.driver()` for `undefined`.
