---
"@spinajs/configuration-db-source": minor
---

From the 3.x merge-up (#929). `configuration.db.changed` is emitted with (slug, previous, next) after the poll changed a value.

The watch poll emits `CONFIGURATION_DB_CHANGED_EVENT` on the root DI container for each shared value it changed, once `Configuration.set()` accepted it and only when the value the configuration then holds differs from the previous one; `next` is the value the configuration holds afterwards. A row of a branch emits nothing. A listener that throws is logged and the poll goes on; listeners are not awaited.
