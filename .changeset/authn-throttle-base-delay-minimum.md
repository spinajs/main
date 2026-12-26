---
"@spinajs/authn": major
---

A `baseDelayMs` of `0`, `null` or `false` under `authn.throttle` now stops the start with an error that names the key. It was accepted before and switched off the wait after failed attempts. `MemoryAuthnThrottle` and `DbAuthnThrottle` refuse a `0` in their constructor parameters too.

Migration: set `baseDelayMs` to at least `1`, or remove the entry to get the default. If you set `0` on purpose, raise `free` instead: it is the number of attempts that need no wait.
