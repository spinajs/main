---
"@spinajs/audit": minor
---

`AuditTrail.verifyEach()` verifies a sealed trail on every connection its reader reads, the trail's own first, and yields `{ connection, report }` per connection (new type `AuditVerification`). `AuditReader.verifyEach(trail)` is the reader's side: by default `verify` on the trail's own connection, refused like `verify` when the reader cannot verify.
