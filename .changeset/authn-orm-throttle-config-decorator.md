---
"@spinajs/authn-orm": major
---

`DbAuthnThrottle` reads `authn.throttle` and `authn.audit.hashKey.secret` through `@Config` only. `DbAuthnThrottle.init()` is removed: `params` and `rowKey()` work as soon as DI has resolved the throttle. Delete the `await throttle.init()` call.
