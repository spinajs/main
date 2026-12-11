---
"@spinajs/orm": patch
---

A model whose class registers after `DI.resolve(Orm)` (imported later, or never decorated with `@Model`) no longer fails with a bare `Error('Not implemented')` on its first static call. The `ModelBase` statics now throw an `OrmException` that names the model, the method and the fix: `Invoice.where(): the Orm has not installed the model methods of Invoice; decorate it with @Model(), import it before DI.resolve(Orm) and await that resolve before the call`. `@Model` on a class declared after the root container's `Orm` resolved also logs a warning on the `ORM` logger at import time (`Model Invoice was registered after the Orm resolved; ...`), through the new `Orm.lateModel()`. Late models are still not registered on the fly.
