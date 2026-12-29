---
"@spinajs/orm": major
"@spinajs/orm-cli": major
---

`MigrationRunner.down(name)` and `migrate-down --name` roll the named migration back whatever batch it was applied in. They looked in the last batch only, so an older migration was reported as "not applied" and stayed. The false warning that the other migrations of the batch have no registered class is gone, and with it the notice `migrate-down --name` printed about it. A custom `OrmMigrationService` gets `named: true` in the options of `down()` for such a call.
