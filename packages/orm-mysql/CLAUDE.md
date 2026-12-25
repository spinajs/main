# @spinajs/orm-mysql

For editing this package. Behaviour: [docs/orm-mysql/README.md](../../docs/orm-mysql/README.md). Rules shared by all
drivers: [packages/orm-sql/CLAUDE.md](../orm-sql/CLAUDE.md).

A wrong change here leaves transactions half committed or gives an inserted model the key of another row.

## Test

From this directory, no server needed: `npx mocha test/errors.test.ts --grep "ER_DUP_ENTRY" --bail`.

- **Never run `npm run test:integration` on the shared container**: `test/integration/infra.test.ts` runs
  `docker restart` on it and has no switch to skip that.
- `npm test` needs a server too: `test/mysql.test.ts` connects to port 13306. Name the files instead.
- The server is the container of `docker compose --profile test up -d mysql` (repository root). `ORM_TEST_MYSQL_PORT`
  moves its port.
- CI runs only the integration suites, on `mysql:8.0` (`.github/workflows/migrations-mysql.yml`), and skips the unit
  tests (`scripts/coverage/local-only.json`): run them yourself.

## Invariants

- **Every connection passes through `acquire()`**, which waits for `SET time_zone` and destroys a connection where it
  failed. `Pool.getConnection()` alone can write datetimes in the server's zone.
- **Autocommit is off inside a transaction and restored only after `COMMIT` or `ROLLBACK` answered.** `SET autocommit =
  1` commits an open transaction, and a connection pooled at 0 never commits its next user's writes. So `_dispose()`
  destroys the connection when either step is not confirmed.
- **After a deadlock the whole transaction is gone.** `noteServerRollback()` sets `rolledBackBy`; every statement,
  savepoint and commit must ask `refusedByServer()` first, or later statements run in a new implicit transaction.
- **`isRetryableError()` stays false inside a transaction**, and for a `WriteOutcomeUnknown`: a write that was sent and
  got no answer. `OrmDriver` checks both, so add a code in `isTransportError()`; it must mean that the statement was not
  executed.
- **`insertedKeys()` returns `undefined` unless the OK packet proves the keys.** A batch needs one plain `INSERT` and a
  known `auto_increment_increment`, tracked per connection. `FOUND_ROWS`, the `mysql2` default, stays on: affected rows
  count matched rows, also unchanged ones.
- **`mysql2` puts the bindings into the text itself, with backslash escapes.** Nothing is safe under
  `NO_BACKSLASH_ESCAPES`, so `openPool()` refuses such a server. Inline a value with `MySqlLiteralQuoter`: doubled
  quotes alone leave the backslash active.
- **`mySqlLockName()` is fixed**: two application versions with different names migrate at the same time.

## Where a change reaches further

- **`MySqlSSHOrmDriver` shares `poolConfig()` and `openPool()`.** A new way to open a connection needs
  `dedicatedConnectionOptions()`, or it bypasses the tunnel.
- **A `decimalNumbers` or `supportBigNumbers` setting changes result types**: change `ResponseSchemaTypes` and
  `src/sql-dialect.ts` with it, or the OpenAPI schema and typed SQL are wrong.
- **`mySqlSessionZone()` sets three zones that must agree:** session, `mysql2` option and converter.
