# Differences from a server

PGlite runs the SQL of the postgres driver on one session in your process. This page says which results of a test on PGlite also hold on a server, and which do not.

## What matches a server

- Values are bound with node-postgres' own `prepareValue`, and every type is parsed by the postgres driver's own
  parsers: `int8` and `numeric` come back as strings, `date` and `timestamp` as UTC instants, `interval` as an object,
  `bytea` as a `Buffer`.
- The session runs in UTC, like every pooled session of the postgres driver.
- Errors carry the server's SQLSTATE, table, constraint and column, so `UniqueViolation` and `ConstraintViolation`
  map as on a server.
- A `raw()` statement without bindings may hold several statements; with bindings PostgreSQL accepts one.
- What the postgres driver refuses is refused here too: scheduled events and `cloneTable()` throw `MethodNotImplemented`.

## What differs

- **One session.** The pool hands out its single client in request order. A transaction holds it from `BEGIN` to
  `COMMIT`; anything else waits, up to `Pool.AcquireTimeout`. `supportedFeatures().concurrentTransactions` is `false`,
  so outermost transactions queue. A statement that waits longer fails with `timeout exceeded when trying to connect:
  the PGlite session stayed busy for <n> ms`. All four isolation levels are accepted, but nothing runs beside the
  transaction, so they never show a difference. A test that needs a second, independent session (lock waits,
  isolation against a concurrent commit) needs a server.
- **No retry.** A failed statement is never sent again on a new connection, because that could be an empty database:
  `isRetryableError()` always answers `false`.
- **A long transaction can lose the database.** The health check waits for the session too. When a transaction holds it
  longer than `Pool.AcquireTimeout` (10 s by default) during a check, the check closes the instance and opens a new one:
  the transaction fails with `PGlite is closed`, and an in-memory database starts empty. Set
  `Resilience.HealthCheckInterval: 0`, or raise `Pool.AcquireTimeout`, when transactions run that long. A `Shared`
  instance stays open while another connection holds it.
- **The migration lock is the lock-table row.** The postgres session lock needs a second session; see
  [Locking](../orm/31-running-migrations.md#locking).
- **A client released with an error is rolled back, not replaced.** Where the postgres driver destroys a pooled
  client (a transaction that failed to open, a failed `ROLLBACK`), the pool adapter runs `ROLLBACK` on the one session
  before the next lease, so it leaves the failed transaction instead of refusing every later statement (25P02). If
  that `ROLLBACK` fails too (the PGlite instance itself is broken), the pool is ended: waiting and later leases fail
  with "failed to roll back". The next health check (`Resilience.HealthCheckInterval`, 30 s by default) or
  `driver.connect()` then opens a new instance: an in-memory database starts empty, a `Filename` directory reopens at
  its last commit, and a `Shared` instance is replaced only after every connection on it has let go.
- **`statement_timeout` has no effect.** A statement runs to its end, and Node.js runs nothing else meanwhile.
- **A newer PostgreSQL**: PGlite (`@electric-sql/pglite`) 0.5.10 runs PostgreSQL 18.6, while the integration tests of `@spinajs/orm-postgres` use a 16.6 server.
- **Its own SQL dialect profile.** The driver declares `pglite` (`PGLITE_SQL_DIALECT`), which types raw rows exactly as the `postgresql` profile does. An app that uses PGlite in tests and postgres in production should leave `package.json#spinajs.orm.dialects` unset, or set it per connection.

## Streaming

`supportedFeatures().streaming` is `true`: outside a transaction `query.stream({ batchSize })` reads a `WITH HOLD`
cursor (`DECLARE`, one `FETCH batchSize` per batch, `CLOSE` also when the loop breaks or throws) instead of
`pg-cursor`, which needs a socket client. A query without an order streams too. Each statement takes the session for
itself, so the loop body may query the same connection, which a batched `populate` does. A `WITH HOLD` cursor is
computed in full when its `DECLARE` commits, so a stream on PGlite holds its whole result in memory: fine for tests,
not a server's behaviour. Inside a transaction a stream pages by keyset, as on every driver.

`for await` closes the cursor however the loop ends. An iterator driven by hand with `next()` and dropped without
`return()` leaves its cursor, and the result it holds, open until the instance closes: at `disconnect()`, or with
`Options.Shared` when the last connection on the shared instance lets go. When a `FETCH` fails, the stream rejects
with that error, also when the `CLOSE` that follows fails.

## Query plans

`driver.explain(sql, bindings)` is the postgres driver's `EXPLAIN (FORMAT JSON)`, inherited unchanged; see
[Plans: postgres](../orm/13-observability-and-resilience.md#plans-postgres). PGlite has one session, so the EXPLAIN
cannot run beside an open transaction: never await `explain()` inside one. It fails with the acquire timeout, or never
settles when session settings apply.

## Related

- [Transactions](../orm-postgres/02-transactions.md): the transaction code this driver inherits, on a pool of sessions.
- [Connection](01-connection.md): `Pool.AcquireTimeout` and `Resilience.HealthCheckInterval`.
- [Observability and resilience](../orm/13-observability-and-resilience.md): streams, plans and the health probe on every driver.
