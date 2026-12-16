---
"@spinajs/compliance": patch
---

The activity sections (`personal-reads`, `deletions`, `security`) read every trail with `AuditTrail.sinceEach()`, so events and erasure records a transaction wrote to the trail's table on another connection are in the bundle. An event read there carries `connection` in its reference (`EventRef`, `ErasureRef`), since its `seq` is a position on that connection. `personal-reads.first` and the three erasure lists of `deletions` are ordered by time, trail, connection (the trail's own first), then seq.
