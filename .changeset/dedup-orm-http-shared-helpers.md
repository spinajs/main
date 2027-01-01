---
"@spinajs/orm-http": patch
---

Uses the shared `isThenable`, `isStringArray` and `isObjectLike` helpers instead of local copies, and one throwing helper for malformed input instead of three; no behaviour change.
