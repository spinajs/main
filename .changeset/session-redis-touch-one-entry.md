---
"@spinajs/session-provider-redis": major
---

Renewing a session no longer overwrites a value that another request stored meanwhile. `RedisSessionStore.touch(session, only?)` writes the one entry `only` names and keeps every other entry as it is stored; the session issuer passes it.

- Parallel requests that renew one session no longer fail with `Session touch lost 10 races in a row`: a renewal ends when another one was faster.
- More than ten writes to one session at the same moment can still fail with an error. A failed `set()` has stored nothing.
- `touch` no longer writes over a row whose `Data` does not decode. It returns `false` and logs a warning.
- During a rolling update processes with the old version still write all data. The change is complete once every process runs the new version.

Breaking for subclasses:

- An override of `touch` must pass the second argument on: `super.touch(session, only)`. Without it the whole `Data` is written, as before.
- The protected `expirationEquals()` is gone. Use `sameInstant()` of `@spinajs/util`. An override of it still compiles but is not called any more.
