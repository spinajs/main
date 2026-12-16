---
"@spinajs/privacy": minor
---

Retention of personal data. `applyRetention({ scope: 'global' })` blanks the personal columns whose retention ran out (counted from `@CreatedAt` or `retentionFrom`) and deletes the expired rows of `erase: 'delete'` models after nullifying the keys that reference them; rows already erased are skipped, every model runs in its own transaction, and `retained` is told to the listeners with the written keys. A model that fails does not stop the others; the run then rejects with `RetentionFailed`. The subpath `@spinajs/privacy/scheduler` declares the daily schedule `privacy.retention` (`PrivacyRetentionTask`) for the models that are not tenant models.
