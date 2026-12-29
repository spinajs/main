---
"@spinajs/orm": patch
---

`DefaultMigrationService.up()` and `down()` share one method that puts migrations into transactions, `runUnits()`; what runs in which transaction is unchanged.
