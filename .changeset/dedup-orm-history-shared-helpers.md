---
"@spinajs/orm-history": patch
---

Uses the shared `isStrictPlainObject`, `isObjectLike` and `isModelClass` helpers instead of local copies, and one JSON parse helper instead of two; no behaviour change.
