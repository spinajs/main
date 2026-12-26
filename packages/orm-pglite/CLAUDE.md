# @spinajs/orm-pglite

For editing this package. Behaviour and API: [docs/orm-pglite/README.md](../../docs/orm-pglite/README.md).

`PgliteOrmDriver` is `PostgresOrmDriver` over one in-process session. Fix SQL, types and errors in `orm-postgres`; this
package holds only what one session changes. `@spinajs/testing-orm` builds its test databases on it.

## Test

From `packages/orm-pglite`, no server needed:
`npx mocha --config ../orm-sqlite/.mocharc.json --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`. The own
`.mocharc.json` adds the whole suite. `orm-postgres` loads from `lib/`: rebuild it first.

The `orm-postgres` integration suite also runs on PGlite, from `packages/orm-postgres`:
`ORM_TEST_POSTGRES_DRIVER=pglite npm run test:integration`. Never leave out the variable: the plain command restarts the
shared container. Suites that need a server are skipped, each with its reason in
`packages/orm-postgres/test/integration/pglite-mode.ts`.

## Invariants

- **Nothing may wait for a second lease while it holds the session.** `dumpDataDir()`, `explain()`, a plain statement
  of another connection: inside a transaction each one waits for the transaction that awaits it.
- **`PglitePool`, `PglitePoolView` and `PglitePoolClient` copy the part of `pg` the postgres driver uses.** A new
  `Pool` or client call in `orm-postgres` needs its twin here. `command` counts too: `_commit()` reads `ROLLBACK` there.
- **A client released with an error is rolled back**, because it cannot be replaced. A failed `ROLLBACK` ends the pool.
- **No retry and no reconnect of a statement** (`isRetryableError()` is `false`): a new instance can be empty.
- **Parsers go with every query.** PGlite installs array parsers of its own at start, and `pgCompatibleParsers()`
  overrides them per call.
- **Cursor names are random.** Connections with one `Options.Shared` share a session, so a name per driver collides.
- **`acquireSharedPglite()` needs one `release()` per call**, on error paths too, or the instance keeps the process
  alive.

## Where a change reaches further

- **`src/sql-dialect.ts` is a copy of the postgres profile** under another name: change a column type in both.
- **`resolve()` unregisters `PostgresMigrationLock`.** Another postgres service that opens a client of its own
  (`openDedicatedClient()`) must be unregistered here as well.
