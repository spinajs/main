---
"@spinajs/orm": patch
---

A model whose class registers after `DI.resolve(Orm)` (imported later, or never decorated with `@Model`) no longer fails with a bare `Error('Not implemented')` on its first static call. The `ModelBase` statics now throw an `OrmException` that names the model, the method and the fix: `Invoice.where(): Invoice was not registered when the Orm resolved; import it before DI.resolve(Orm)`. Late models are still not registered on the fly.
