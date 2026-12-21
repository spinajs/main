---
"@spinajs/workflow": patch
---

Uses the shared `isCrash`, `tryStringify` and `numberOrNull` helpers instead of local copies; `isCrash` and `safeStringify` stay exported as re-exports. A `crash` getter that throws now reads as "not a crash" instead of throwing.
