---
'@spinajs/audit-orm': patch
---

`AuditDataSubjectIndexMigration` reads the table's indexes through `driver.schema()`, so audit-orm builds against the lean `OrmDriver`.
