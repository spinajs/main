---
"@spinajs/authn-orm": patch
---

`DbAuthnThrottle` no longer re-checks the `authn.throttle` limits it reads from the configuration (the `@spinajs/authn` schema validates them at boot); limits passed to its constructor are still checked.
