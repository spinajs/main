---
"@spinajs/session-provider-db": minor
---

Renewing a session in `DbSessionStore` no longer overwrites a value that another request stored meanwhile. `touch(session, only?)` writes the one entry it is given and keeps every other entry as it is stored; when another write comes first, it reads the row again and repeats. After ten lost writes in a row it throws `SessionWriteConflict`: `SessionIssuer.set()` passes the error on, a renewal is skipped.

- A subclass that overrides `touch` must pass `only` on to `super.touch(session, only)`.
- The store must read from the server it writes to: behind a proxy that sends reads to a replica, `SessionIssuer.set()` can lose ten times and throw, and a renewal is skipped.
- Do not call `SessionIssuer.set()` or `restore()` inside a transaction of your own on the session connection.
- During a rolling update processes with the old version still write all data. The change is complete once every process runs the new version.
