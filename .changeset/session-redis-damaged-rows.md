---
"@spinajs/session-provider-redis": major
---

A stored session that cannot be read now counts as signed out. `RedisSessionStore.restore()` answers `null` for it, where it threw an error and the request failed. The store reads rows with `StoredSessionReader` of `@spinajs/authn-session`, so all stores treat a damaged row in the same way. This is released together with the change of `decodeSessionData()`: update both packages together.

- `Data` that does not decode, a missing or unreadable `Creation`, or a `State` other than `active` and `pending` ends the session, as an unreadable `Expiration`, `Impersonator`, `ExternalKey` or `Tenant` already did. A stored `null` in the last three now means none.
- `restore()` and `listBySubject()` no longer delete an expired or damaged session, and keep its id in the index sets. A process that cannot read a session, for example an old one during a rolling update, treats the user as signed out, and the session stays for the processes that can read it. Redis removes expired keys at their TTL.
- A revocation by subject deletes a damaged session of that subject without counting it.
- Two limits, as before: `deleteByExternalKey()` and `deleteByTenant()` do not find a session whose own `ExternalKey` or `Tenant` cannot be read, and no revocation deletes a value without a readable owner. Such a session signs nobody in.
- The warning about a damaged row comes from the logger `session-store`. It names the subject and the fields.

Breaking for subclasses of `RedisSessionStore`:

- The protected `expirationOf()`, `instant()`, `creationOf()` and `hasReadableCreation()` are gone, and `toSession()` has no parameters `lenient` and `quiet`. Old overrides of the four still compile but are not called: replace `StoredSessionReader` instead.
- `restore()` no longer calls `delete()` for an expired session. A subclass that counts in `delete()` does not see sessions that end by expiry.
- `lookup()` leaves out a row it cannot tie to the set, where it listed the id in `stale`.
