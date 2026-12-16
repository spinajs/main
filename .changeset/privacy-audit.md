---
"@spinajs/privacy": minor
---

Audit integration, subpath `@spinajs/privacy/audit` (optional peer `@spinajs/audit`): `PersonalDataSubjectResolver` stamps `dataSubject` on events about a `@DataSubject` row or a personal row one hop from it, and the required listener `PrivacyAuditRecorder` blanks the person's audit and history payloads on every trail but `privacy.audit.keep` when they are erased (by data subject, and per row with the keys the erasure wrote). A trail whose store cannot be read back is reported in `report.audit.notErasable`, one that masks `dataSubject` in `report.audit.partial`; any other failure fails the erasure. Erasures and exports are recorded as `privacy.erasure` and `privacy.export`. Importing the subpath lifts the history refusal of erasure.

The `erased` event carries `subjectErased`; it is false for the committed part of a failed erasure that has not reached the subject, and the recorder then forgets only the rows written. The `privacy.erasure` record carries it too.
