---
"@spinajs/queue": patch
---

Uses the shared `isCrash`, `isNonNegativeInt`, `numberOrNull` and `truncate` helpers instead of local copies; `isCrash` is still exported from `@spinajs/queue` as a re-export. A `crash` getter that throws now reads as "not a crash" instead of throwing, and a routing `delayMs` above 2^53 is rejected as invalid.
