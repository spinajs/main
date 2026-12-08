---
'@spinajs/orm': patch
---

`MigrationRunner.up()` re-reads the table info of the models its migrations touched, so a model of a table it created can write right after it; `OrmMigrator.migrate()` no longer reads it a second time.
