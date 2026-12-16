---
"@spinajs/orm-history": patch
---

A number that is not finite is kept in the history as `{ "$nonFinite": "Infinity" }` (`"-Infinity"`, `"NaN"`) instead of `null`. PostgreSQL hands a timestamp `infinity` or `-infinity` over as such a number, so the history read it as no value: an assignment or a policy that expired at `-infinity`, which the stores refuse to read, replayed as one that never expires. It now reads as unreadable, and a decision that read it replays as `unreplayable`. Entries recorded before this
version keep `null`.
