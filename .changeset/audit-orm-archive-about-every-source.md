---
'@spinajs/audit-orm': patch
---

`aboutEach` on a shipping trail read through `ArchiveAuditReader` walks every source of the archive without a `source`, the trail's own first, so it reads what `forgetDataSubject` blanks.
