---
'@spinajs/audit-orm': patch
---

`AuditArchiveTableMigration` creates `<table>_data_subject (data_subject, seq)` with a new archive table. `AuditDataSubjectIndexMigration` adds nothing to a table that already has an index of that name.
