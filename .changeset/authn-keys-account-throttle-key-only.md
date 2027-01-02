---
"@spinajs/authn-keys": major
---

`JwsAssertionStrategy`, `HttpSignatureStrategy` and `KeyChallengeStrategy` answer one throttle key, `account`, and their `throttleKeys(credentials)` takes no context. The `account-ip` key they also answered was dropped by the core, which builds its own; the keys that count, and so the waits that are running, stay the same.

A subclass of these three that overrides `throttleKeys(c, ctx)`, or code that calls it on them with two arguments, no longer compiles: drop `ctx`.
