---
"@spinajs/authn": patch
"@spinajs/authn-testing": minor
"@spinajs/authn-token": patch
---

`TokenStrategy` and `JwtBearerStrategy` answer one throttle key, `account`. The `account-ip` key they also answered was dropped by the core, which builds its own; the keys that count, and so the waits that are running, stay the same.

`runStrategyConformance` no longer asks a per-request strategy for an `account-ip` key. A strategy that answers one still passes.
