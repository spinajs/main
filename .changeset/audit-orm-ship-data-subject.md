---
"@spinajs/audit-orm": minor
---

Shipping trails erase by data subject and by many subjects. `ShippedAuditReader` blanks the buffered events in `audit_outbox` and the archived ones for `forgetDataSubject` and `forgetSubjects` (adding the buffered and archived count of each subject), `ArchiveAuditReader` maps `source` to the driver name for both, and the queue consumer blanks arriving events of an erased data subject, including events with a data subject and no subject, and, for an arriving data-subject erasure record, the archived events of that person up to its `at` in its tenant.
