---
"@spinajs/authn-keys": patch
---

`JwsAssertionStrategy`, `HttpSignatureStrategy` and `KeyChallengeStrategy` answer one throttle key, `account`, and their `throttleKeys(credentials)` takes no context. The `account-ip` key they also answered was dropped by the core, which builds its own; the keys that count, and so the waits that are running, stay the same.
