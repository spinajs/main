---
"@spinajs/session-provider-db": major
---

A stored session that cannot be read no longer fails the request. `DbSessionStore.restore` answers `null` for a row whose `Data` does not decode, so the user signs in again; it threw before. The store reads its rows with `StoredSessionReader` of `@spinajs/authn-session`, as the other stores do: a row with any column that cannot be read counts as expired, `touch` leaves it as it is, and `deleteBySubject` still deletes it, without counting it as a live session.

- `listBySubject` leaves out a row whose `Data` does not decode; it listed it with empty `Data` before.
- A row with a `NULL` or unknown `State` counts as expired; it was read as `pending` before.
- The protected `toSession(row, lenient)` has no second parameter any more.
- The warning about such a row comes from the logger `session-store` instead of `db-session-store`, at most once per read. It names the subject and the fields.
- `Data` stored as a binary value counts as damaged. The store never writes one.

Update together with `@spinajs/authn-session`, whose `decodeSessionData` now throws for JSON that is not session data.
