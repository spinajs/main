---
"@spinajs/audit-orm": minor
---

Table trails read and erase by data subject. `TableAuditReader` filters by `dataSubject` byte for byte, redacts one data subject or many subjects on every connection that holds the trail table (`forgetSubjects` in chunks of 500 ids, matching ids byte for byte), and `listEach` walks those connections for `aboutEach`. `verify` accepts a data-subject erasure record as the explanation of the payloads it blanked. The new migration `AuditEventDataSubject_2026_12_15_00_00_00` adds `audit_event_data_subject (data_subject, seq)`; a trail table of your own, `orm_history` included, needs an `AuditDataSubjectIndexMigration` subclass that names it.
