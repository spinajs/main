---
'@spinajs/users-http': major
---

Breaking: `AccountGuard` no longer declares `assertCanDisable?: never`, so a subclass method of that name compiles and is never called. Put a disable rule in `AccountStanding` or in a hook beside `AccountDisableHook`.
