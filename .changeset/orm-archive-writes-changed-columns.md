---
"@spinajs/orm": patch
---

`archive()` writes `@Archived` and the instance's pending changes, as `update()` does, not the whole row; a column changed by another write since the load (another instance's `update()` with its `@UpdatedAt` stamp, a static update) is no longer reverted. Changes made on the instance before the call are still written; the `@SoftDelete` column is never written.
