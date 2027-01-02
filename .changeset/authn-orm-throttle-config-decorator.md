---
"@spinajs/authn-orm": major
---

`DbAuthnThrottle` reads `authn.throttle` through `@Config` only. `DbAuthnThrottle.init()` is removed: `params` works as soon as DI has resolved the throttle. Delete the `await throttle.init()` call.
