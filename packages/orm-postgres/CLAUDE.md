# @spinajs/orm-postgres

For editing this package. Behaviour: [docs/orm-postgres/README.md](../../docs/orm-postgres/README.md). Rules shared by
all drivers: [packages/orm-sql/CLAUDE.md](../orm-sql/CLAUDE.md). Row security and session settings isolate tenants: a
wrong change shows rows instead of failing.

## Test

From this directory, no server needed:
`npx mocha --config ../orm-sqlite/.mocharc.json test/errors.test.ts --grep "23505" --bail`. The own `.mocharc.json` adds
the whole suite to a file argument.

- `npm test` needs no server: the unit suites compile against `FakePostgresDriver` (`test/fixture.ts`).
- **Never run `npm run test:integration`**: `infra.test.ts` runs `docker restart` on the shared container.
- The integration suites use the container of `docker compose --profile test up -d postgres` (repository root) on port
  15432; `ORM_TEST_POSTGRES_PORT` moves it.
- `orm-pglite` runs this driver in the process and shows real PostgreSQL behaviour, except locks between sessions,
  timeouts and reconnects: it has one session.

## Invariants

- **A client goes back to the pool only when the server answered.** After a client timeout the statement may still run:
  `queryOnPooledClient()`, `executeStreamOnDb()` and `_dispose()` release with `true`, which destroys the client.
- **`_commit()` can refuse.** It throws `TransactionAborted` after a failed `ROLLBACK TO SAVEPOINT` (`rollbackFailed`),
  after a statement without an answer (`abandoned`), and when `COMMIT` answers with the tag `ROLLBACK`, which
  PostgreSQL does without an error. A new path that runs statements in a transaction must set these fields.
- **`isRetryableError()` stays false inside a transaction**, and for a `WriteOutcomeUnknown`: a write that was sent and
  got no answer. `OrmDriver` checks both, so add a code in `isTransportError()`; it must mean that the statement was not
  executed.
- **Only `toDriverStatement()` skips quoted text, `?|` and `?&`.** `toPositionalParameters()` is no replacement.
- **A policy compiler throws instead of writing a policy that protects nothing**, such as empty conditions. Policies are
  DDL: their values are inlined through `LiteralQuoter`, never bound.
- **An unset or empty setting matches no row** in the column, list and record conditions of
  `PostgresSessionSettingStatement`: keep `current_setting(name, true)` with `NULLIF(…, '')`.
- **Every new way to open a client needs `UTC_TYPES` and an `error` listener**: without one, a lost connection ends the
  process.

## Where a change reaches further

- **`PgliteOrmDriver` extends this driver**: run the matching `orm-pglite` tests. A new call on a `pg` pool or client, a
  service that opens its own client and a change in `src/sql-dialect.ts` need a change there too.
- **`openDedicatedClient()` repeats the `search_path` of `connect()`.** A session setting added to one goes into both.
- **`authz-orm` compares the driver name** (`orm-driver-postgres`, `orm-driver-pglite`) in
  `src/ancestors/rebuild-lock.ts`: another name loses its lock timeout.
