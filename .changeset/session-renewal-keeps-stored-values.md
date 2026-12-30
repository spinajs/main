---
"@spinajs/authn-session": major
---

Renewing a session no longer overwrites a value that another request stored meanwhile. `SessionProvider.touch(session, only?)` has a new optional parameter: the store writes that one entry and keeps every other entry as it is stored. `DefaultSessionIssuer` passes it from `set` and from the renewal in `restore`. The memory store supports it.

- A store of your own keeps compiling and works as before. To support `only`, implement `touch` with the new protected helper `renewStored()`; the docs page on writing a session store shows it. A subclass that overrides `touch` must pass `only` on to `super.touch(session, only)`.
- Breaking for a subclass of `DefaultSessionIssuer`: an entry that an overridden `refresh()` adds to `session.Data` is no longer stored, because the renewal writes the last-seen entry only. Store it with `this.Store.touch(session, key)`.
- When other requests write a session first ten times in a row, `SessionIssuer.set()` throws and the value is not stored. Call it again.
- Update all `@spinajs` packages of the application together. A SQL store must read from the server it writes to: behind a proxy that sends reads to a replica, a renewal can lose ten times and fail.
- During a rolling update processes with the old version still write all data. The change is complete once every process runs the new version.
