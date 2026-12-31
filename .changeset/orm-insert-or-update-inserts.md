---
"@spinajs/orm": major
---

`insertOrUpdate()` on a new model inserts the row when its UPDATE reaches none. It stored nothing and answered
`RowsAffected: 0`, so a new model with a `uuid` or an `assigned` key was never saved this way. An `update()` that reaches no
row now also puts `@UpdatedAt` back.

Migration: code that calls `insertOrUpdate()` on a model built with `new` and relies on `RowsAffected: 0` when the row does
not exist calls `update()` instead. A model with no column besides its key and its version now gets `UniqueViolation` when its row exists; call
`insert(InsertBehaviour.InsertOrIgnore)` for it.
