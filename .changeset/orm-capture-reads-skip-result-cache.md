---
"@spinajs/orm": patch
---

The write capture's before and after row reads and the row re-read of `UnitOfWork.save(model, { reload: true })` ask for the primary, so a registered `QueryResultCache` is never offered them: a `WriteObserver` records the rows the database holds, and a reload never turns an update into an insert on a cached answer. Their routing does not change (a model-less select and a select inside the save's transaction already ran on the primary).
