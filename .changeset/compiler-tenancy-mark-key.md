---
"@spinajs/compiler": patch
---

TEN008 no longer reports `Symbol.for('@spinajs/tenancy-orm:across')`, a key without effect; it reports an assignment to `query.Context.tenancy`.
