---
"@spinajs/session-provider-db": patch
---

Migrations that had an empty `down()` now undo their `up()`, so a rollback leaves the schema as it was before them.
