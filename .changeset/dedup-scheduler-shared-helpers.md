---
"@spinajs/scheduler": patch
---

Uses the shared `isCrash`, `isPlainObject`, `omitUndefined`, `numberOrNull` and `BoundedMap` helpers instead of local copies; `isCrashError` and `defined` stay exported as aliases. A `crash` getter that throws now reads as "not a crash" instead of throwing.
