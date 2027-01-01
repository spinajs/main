---
"@spinajs/authn-session": minor
---

`MemorySessionStore.touch()` renews a session by the rules of the persistent stores. Parallel requests that renew one session write it once. Of parallel writes of one entry one stays, and a write that loses to other writes of the session ten times in a row throws `SessionWriteConflict`, which `SessionIssuer.set()` passes on.
