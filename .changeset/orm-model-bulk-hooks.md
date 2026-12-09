---
"@spinajs/orm": minor
---

Bulk hooks. `ModelHook.beforeBulk(ctx)` and `afterBulk(ctx, result)` run around every model write that has no instance: `Model.update(data)`, `Model.destroy(...)`, `Model.insert(...)` with plain rows, the orphan and junction statements of `save()`, the statements a relation list's `sync()` and `update()` write beside their members, and any insert, update or delete builder created on a model. The builder fires them itself when it executes, after its narrowing check and around every query middleware, so no write site has to bind them; the statement of an instance write runs its row hooks instead. `ctx` holds `operation` (`insert`, `update`, `delete`, `soft-delete`), `model`, `query`, `driver` and `relation`; `afterBulk` gets the driver's result, not rows. `query.Context.instanceWrite` is `true` on the statement of an instance write.

A hook class that implements `beforeBulk` or `afterBulk` and no `appliesTo()` runs for the write statements of every model, the tables of framework packages included.
