---
"@spinajs/orm": minor
---

`MigrationRunner.resolve(name, action, { connection, placement })` resolves a `PerPlacement` migration on a placement connection, so a failed placement run can be cleared without editing its tracking table by hand.
