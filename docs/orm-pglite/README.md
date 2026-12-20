# @spinajs/orm-pglite

PostgreSQL in the test process. `PgliteOrmDriver` is the postgres driver (`@spinajs/orm-postgres`) over
[PGlite](https://pglite.dev), a WASM build of PostgreSQL (`@electric-sql/pglite` 0.5.10, PostgreSQL 18.6). Queries are compiled
by the same postgres compilers production uses, so a test on PGlite checks the SQL a server would run.

## Recipes

Step-by-step guides, from a local database without a server to a schema or a snapshot per test: [orm-pglite recipes](recipes/README.md).

## Connection

```ts
{
  Driver: 'orm-driver-pglite',
  Name: 'default',
  // optional: a data directory to keep the database in; unset or ':memory:' keeps it in memory
  Filename: ':memory:',
  Options: {
    Schema: 'app',                    // created when missing, set as search_path
    LoadDataDir: '/tmp/template.tar', // a dumpDataDir() tarball (path or Blob) to start from
    RelaxedDurability: false,
  },
}
```

Importing `@spinajs/orm-pglite` registers the driver under `orm-driver-pglite`.

## What matches a server

- Values are bound with node-postgres' own `prepareValue`, and every type is parsed by the postgres driver's own
  parsers: `int8` and `numeric` come back as strings, `date` and `timestamp` as UTC instants, `interval` as an object,
  `bytea` as a `Buffer`.
- The session runs in UTC, like every pooled session of the postgres driver.
- Errors carry the server's SQLSTATE, table, constraint and column, so `UniqueViolation` and `ConstraintViolation`
  map as on a server.

## What differs

- **One session.** The pool hands out its single client in request order. A transaction holds it from `BEGIN` to
  `COMMIT`; anything else waits, up to `Pool.AcquireTimeout`. `supportedFeatures().concurrentTransactions` is `false`,
  so outermost transactions queue. A test that needs a second, independent session (lock waits, isolation against a
  concurrent commit) needs a server.
- **No reconnect.** A failed statement is never retried on a new connection: that would be an empty database.
- **A client released with an error is rolled back, not replaced.** Where the postgres driver destroys a pooled
  client (a transaction that failed to open, a failed `ROLLBACK`), the pool adapter runs `ROLLBACK` on the one session
  before the next lease, so it leaves the failed transaction instead of refusing every later statement (25P02). If
  that `ROLLBACK` fails too (the PGlite instance itself is broken), the pool is ended: waiting and later leases fail
  with "failed to roll back". The next health check (`Resilience.HealthCheckInterval`, 30 s by default) or
  `driver.connect()` then opens a new instance: an in-memory database starts empty, a `Filename` directory reopens at
  its last commit, and a `Shared` instance is replaced only after every connection on it has let go.
- **A newer PostgreSQL**: PGlite 0.5.10 runs PostgreSQL 18.6, while the CI server runs 16.6.
- **Its own SQL dialect profile.** The driver declares `pglite` (`PGLITE_SQL_DIALECT`), which types raw rows exactly as the `postgresql` profile does. An app that uses PGlite in tests and postgres in production should leave `package.json#spinajs.orm.dialects` unset, or set it per connection.

## Query plans

`driver.explain(sql, bindings)` is the postgres driver's `EXPLAIN (FORMAT JSON)`, inherited unchanged; see
[Plans: postgres](../orm/13-observability-and-resilience.md#plans-postgres). PGlite has one session, so the EXPLAIN
cannot run beside an open transaction: never await `explain()` inside one. It fails with the acquire timeout, or never
settles when session settings apply.

## Snapshots

`driver.dumpDataDir()` returns a tarball of the whole database; a connection with `Options.LoadDataDir` starts from a
copy of it. `@spinajs/testing-orm` builds its per-test databases this way.

## Running the postgres integration suite on PGlite

```bash
cd packages/orm-postgres
ORM_TEST_POSTGRES_DRIVER=pglite npm run test:integration
```

Suites that need a server (a second session, an admin session, a container restart) are listed with their reason in
`packages/orm-postgres/test/integration/pglite-mode.ts` and are skipped in this mode.

## One instance, many schemas

```ts
{ Driver: 'orm-driver-pglite', Name: 'default', Options: { Shared: 'tests', Schema: 'run_1' } }
```

Connections with the same `Options.Shared` share one PGlite instance per process, created by the first of them;
each runs in its own `Schema` (created when missing, default `public`). The instance has one session, so the pool
hands it to one connection at a time, and sets that connection's `search_path` before every lease whose previous
holder ran in another schema. A transaction keeps the session from `BEGIN` to `COMMIT`: other connections on the
instance wait for it, up to `Pool.AcquireTimeout`. An instance no connection holds closes after a second, so it does
not keep the process alive. `execOnSharedPglite(name, sql)` runs a statement on an open instance (to drop a schema).

`Options.Schema` may be a list. One name is created when missing; a list is used as the search path in order and
nothing is created. Two connections that should see the same tables through different paths need `Options.Shared`:
a connection without it is a database of its own.

`schemas()` returns the search path as on PostgreSQL. `optionsForSchemas(schemas, options?)` returns the options for a
second connection on the same instance that reads `schemas` in that order; it throws `NotSupported`, naming the
connection and `Options.Shared`, when the options it is given name no `Shared` instance, since an instance of its own
cannot be opened a second time.

`schema().schemaComment()`, `createSchema()`, `schemaCommentStatement()`, `schemaNameRefusal()` and `dropSchema()` are PostgreSQL's (see
[Schema DDL and reflection](../orm-postgres/04-schema-ddl-and-reflection.md)).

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
