---
'@spinajs/orm': patch
---

An instance `archive()` attaches write hints to its statement, as `update()` does: the row's key, the loaded row and the columns it writes (the pending columns and the `@Archived()` column). A query cache no longer misses an archive.
