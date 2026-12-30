---
"@spinajs/session-provider-db": patch
---

`DbSessionStore.save()` writes a session with one statement instead of a `SELECT` and an upsert, so every login and every rotation costs one query less. Saving a stored session again now always clears the impersonator, external key and tenant that the new one does not have. Before, the old values stayed when the `SELECT` did not find the row, for example on a read replica that was behind.
