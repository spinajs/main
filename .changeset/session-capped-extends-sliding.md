---
"@spinajs/authn-session": patch
---

`SlidingCappedExpiration` extends `SlidingExpiration` and only adds the cap. `decodeSessionData()` declares its argument as `unknown`, which it always accepted.
