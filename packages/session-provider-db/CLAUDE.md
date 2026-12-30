# @spinajs/session-provider-db

For editing this package. Behaviour and API:
[docs/session-provider-db/README.md](../../docs/session-provider-db/README.md). A mistake here keeps a session
alive after a logout or a ban, or lets a login skip its second factor.

## Test

From `packages/session-provider-db`, one file or one test, in-memory SQLite or PGlite, no server:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Boot with `bootStore()` from `test/support.ts`. It migrates the database and keeps the sweep timer from ticking.
- Check log lines with `logged()` from the same file: the level and the whole entry, so a session id in a field fails too.
- The contract suite is `@spinajs/authn-session/testing`, and tests load it from `lib/`: rebuild `authn-session` after a
  change there. A rule of the contract is tested in that suite, which the Redis and DynamoDB stores run too, not here.
- `kit-conformance.test.ts` runs the session issuer suite of `@spinajs/authn-testing` over this store: rotation, second
  factor, revocation.
- `pglite.test.ts` runs both suites on PGlite, whose driver returns `Data` as a parsed object. Nothing runs on MySQL or on a
  PostgreSQL server.

## Invariants

- **`NULL` in `Expiration` means "never expires".** Write the column through `persistable()`, which turns every value
  that is not a valid `DateTime` into the epoch.
- **A select whose rows go to `toSession()` starts with `this.rows()`.** It reads from the primary, because a replica that
  is behind still has an ended session. It also sets a flag: the converter reads an unreadable `Expiration` as `null`,
  like `NULL`, and without the flag such a session never expires.
- **`toSession()` only maps columns; `StoredSessionReader` of `authn-session` decides what is damaged.** Hand it every
  column as it was read: a revocation cannot match an unreadable `ImpersonatorId`, `ExternalKey` or `Tenant`, so the
  session has to count as expired.
- **The `UPDATE` of `touch()` repeats the checks on `State`, expiry and impersonator**, because the read takes no lock.
  It renews the stored row, not the caller's view, and never writes the `Expiration` of a pending row. The
  read has the same condition: a row only the `UPDATE` refuses is read ten times and ends in an error.
- **With `only`, that `UPDATE` compares `Data` with the text the same server returned**, through `castText()` and
  `equalsExactly()`. Never compare with text encoded here: MySQL and PostgreSQL store JSON in a form of their own.
- **A revocation ends with a `DELETE` by its condition alone**, without `live()`: it takes the damaged and expired rows and
  a row a rotation saved after the first `DELETE`.
- **The sweep's `DELETE` repeats the expiry condition**, or it removes a row renewed or activated after the select. Its
  two conditions stay two queries: one `OR` scans the whole `Expiration` index.
- **Log lines and errors name the subject, never the session id or stored `Data`.** The id is the key of a bearer
  credential, and parser errors quote `Data`.

## Where a change reaches further

- **A new column** also needs a field of `ISession` in `authn-session` and in the Redis and DynamoDB stores. Docs page
  `02-session-table-and-migrations.md` and `recipes/01-keep-sessions-in-a-sql-database.md` list migrations and indexes.
- **`toSession()`, `matching()`, `cleanupExpired()`, `resolve()` and `CleanupInterval`** are documented override points.
  An override of `resolve()` may leave `super` out, so it may only start the timer.
- **`authn.session.db.sweep`**, the schedule name, is a key in `scheduler.schedules` of applications.
- **`DbSessionStore` and `session-provider-connection`** are values in the configuration of applications and in
  `packages/create-spinajs/templates/full/src/config`.
