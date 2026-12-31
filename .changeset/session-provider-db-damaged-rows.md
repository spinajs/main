---
"@spinajs/session-provider-db": major
---

`DbSessionStore` reads its rows with `StoredSessionReader` of `@spinajs/authn-session`, as the other stores do, instead of rules of its own. A row with a column that cannot be read counts as expired: `restore` answers `null`, `touch` answers `false` and leaves the row as it is.

- `restore` and `touch` of a row whose `Data` does not decode threw before. `listBySubject` leaves such a row out; it listed it with empty `Data` before.
- A row with a `NULL` or unknown `State` counts as expired; it was read as `pending` before.
- The protected `toSession(row, lenient)` has no second parameter any more.
- The warning about such a row comes from the logger `session-store` instead of `db-session-store`, at most once per read. It names the subject and the fields.
- `Data` stored as a binary value is not decoded any more. The store never writes one.
