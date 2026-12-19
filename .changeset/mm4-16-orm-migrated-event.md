---
"@spinajs/orm": minor
---

From the 3.x merge-up (#923). `OrmMigrator.migrate()` emits `orm.migrated`.

Once the run locks are released, `migrate()` emits `orm.migrated` on the `Orm`'s container with `(container, orm, applied)`, so a listener of `di.resolved.Orm` that found no tables (a migration tool's `Orm` resolves before it migrates) can look again. A run that applied nothing and a `fake` run emit too; a run that threw does not. A listener that throws is logged and does not change what `migrate()` resolves with.
