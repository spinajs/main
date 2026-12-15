---
"@spinajs/audit": minor
---

Read and erase by data subject: `AuditTrail.about(dataSubject)`, `forgetDataSubject(dataSubject)` (one erasure record per connection, `subject: { type: 'data_subject', id }`) and `forgetSubjects(type, ids)` (one erasure record per subject that had events), `AuditFilter.dataSubject`, and the `AuditReader` methods `redactDataSubject`, `redactDataSubjectEach`, `redactSubjects`, `redactSubjectsEach`, which refuse with `AuditNotSupported` unless a reader implements them. A trail that masks or omits `dataSubject`, or hashes it without `audit.hashKey.secret`, refuses these with `AuditConfigError`. `MemoryAuditReader` implements them, confined to the caller's tenant. `AuditTrail.aboutEach` and `AuditReader.listEach` read a person's events on every connection. `about` and `aboutEach` refuse with `AuditNotSupported` when the reader returns events of another data subject, and every data-subject call refuses a value that is empty or longer than 255 characters.
