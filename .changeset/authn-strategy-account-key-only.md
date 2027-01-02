---
"@spinajs/authn": patch
"@spinajs/authn-testing": minor
"@spinajs/authn-token": major
---

`TokenStrategy` and `JwtBearerStrategy` answer one throttle key, `account`. The `account-ip` key they also answered was dropped by the core, which builds its own; the keys that count, and so the waits that are running, stay the same.

Breaking for a subclass of `TokenStrategy` or `JwtBearerStrategy`: `throttleKeys(c)` no longer takes the context. An override declared as `throttleKeys(c, ctx)` does not compile any more, nor does `super.throttleKeys(c, ctx)`. Drop the second parameter.

`runStrategyConformance` no longer asks a per-request strategy for an `account-ip` key. A strategy that answers one still passes.
