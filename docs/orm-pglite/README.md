# `@spinajs/orm-pglite`

PostgreSQL in the Node process, without a server. `PgliteOrmDriver` is the postgres driver (`@spinajs/orm-postgres`) over
[PGlite](https://pglite.dev), a WASM build of PostgreSQL (`@electric-sql/pglite` 0.5.10, PostgreSQL 18.6). Queries are compiled
by the same postgres compilers production uses, so a test on PGlite checks the SQL a server would run.

It is for tests, local development and small single-process tools. It does **not** open a second session, reconnect
after a failure, or let two processes open one data directory.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-pglite
```

Importing `@spinajs/orm-pglite` registers the driver under `orm-driver-pglite`.

## Quick start

```ts sample
import '@spinajs/orm-pglite';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'main',
        // PGlite creates ./data/pg, but not ./data
        Connections: [{ Name: 'main', Driver: 'orm-driver-pglite', Filename: './data/pg', Options: { Schema: 'shop' } }],
      },
    });
  }
}

export async function countOpenOrders(): Promise<number> {
  // fails on pending migrations: run `npx spinajs migrate-up` first
  const orm = await DI.resolve(Orm);

  return orm.Connections.get('main')!.select().from('orders').where('Status', 'open').selectCount();
}
```

## Features

| Section | What it covers |
| --- | --- |
| [Connection](#connection) | Configuration keys, `IPgliteDriverOptions` |
| [What matches a server](#what-matches-a-server), [What differs](#what-differs) | Which results a test on PGlite proves |
| [Snapshots](#snapshots) | `dumpDataDir()` and `Options.LoadDataDir` |
| [One instance, many schemas](#one-instance-many-schemas) | `Options.Shared`, `execOnSharedPglite()`, `acquireSharedPglite()` |
| [Streaming](#streaming), [Query plans](#query-plans) | `stream()` and `explain()` on one session |
| [Extending the driver](#extending-the-driver) | A driver subclass, the pool adapter |

Everything else (compilers, column types, upserts, transactions, error mapping) is the postgres driver's: see
[`@spinajs/orm-postgres`](../orm-postgres/README.md).

## Recipes

Step-by-step guides, from a local database without a server to a schema or a snapshot per test: [orm-pglite recipes](recipes/README.md).

## Connection

Keys under `db.Connections[]`. `IPgliteDriverOptions` types `Options`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | required | `orm-driver-pglite`, or the string of a subclass | Selects `PgliteOrmDriver`. |
| `db.Connections[].Name` | `string` | required | unique name | Connection name for `@Connection()` and logs. |
| `db.Connections[].Filename` | `string` | in memory | a directory, `:memory:` | Data directory of the database, passed to PGlite as written: placeholders such as `${env:NAME}` are not expanded. The parent directory must exist. |
| `db.Connections[].Options.Schema` | `string \| string[]` | server default; `public` with `Shared` | one name, or a search path in order | One name is created when missing and becomes the `search_path`. A list becomes the `search_path`; nothing is created. |
| `db.Connections[].Options.LoadDataDir` | `string \| Blob` | unset | a `dumpDataDir()` tarball: its path, or the `Blob` | The database starts as a copy of it. With `Filename`, only into a directory that holds no database: a second start fails with `Database already exists, cannot load from tarball`. |
| `db.Connections[].Options.RelaxedDurability` | `boolean` | `false` | | `true`: a statement does not wait for the file system flush. A crash can lose the last writes. |
| `db.Connections[].Options.Shared` | `string` | unset | instance name | Shares one in-memory instance between connections; see [One instance, many schemas](#one-instance-many-schemas). `Filename`, `LoadDataDir` and `RelaxedDurability` are ignored. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | How long a statement waits for the one session. |
| `db.Connections[].Resilience.HealthCheckInterval` | `number` | `30000` | ms, `0` disables | Interval of the health probe; see [Observability and resilience](../orm/13-observability-and-resilience.md#health-probe). |
| `db.Connections[].Migration.*` | object | | | See [Migrations](../orm/10-migrations.md#configuration). |

The keys of a server connection change nothing here: `Host`, `Port`, `User`, `Password`, `Database`, `SSH`,
`Pool.Min`, `Pool.Max`, `Pool.IdleTimeout`, `Options.CancelAbandonedStatements` and the retry keys of `Resilience`.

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
- **The health check never waits for the session.** `ping()` answers `true` while the instance is open, also when a long
  transaction holds the session, so a busy database is never replaced.
- **No reconnect.** A failed statement is never retried on a new connection, because that could be an empty database:
  `isRetryableError()` always answers `false`.
- **The migration lock is the lock-table row.** The postgres session lock needs a second session; see
  [Locking](../orm/10-migrations.md#locking).
- **A client released with an error is rolled back, not replaced.** Where the postgres driver destroys a pooled
  client (a transaction that failed to open, a failed `ROLLBACK`), the pool adapter runs `ROLLBACK` on the one session
  before the next lease, so it leaves the failed transaction instead of refusing every later statement (25P02). If
  that `ROLLBACK` fails too (the PGlite instance itself is broken), the pool is ended: waiting and later leases fail
  with "failed to roll back". The next health check (`Resilience.HealthCheckInterval`, 30 s by default) or
  `driver.connect()` then opens a new instance: an in-memory database starts empty, a `Filename` directory reopens at
  its last commit, and a `Shared` instance is replaced only after every connection on it has let go.
- **`statement_timeout` has no effect.** A statement runs to its end, and Node.js runs nothing else meanwhile.
- **A newer PostgreSQL**: PGlite 0.5.10 runs PostgreSQL 18.6, while the CI server runs 16.6.
- **Its own SQL dialect profile.** The driver declares `pglite` (`PGLITE_SQL_DIALECT`), which types raw rows exactly as the `postgresql` profile does. An app that uses PGlite in tests and postgres in production should leave `package.json#spinajs.orm.dialects` unset, or set it per connection.

## Query plans

`driver.explain(sql, bindings)` is the postgres driver's `EXPLAIN (FORMAT JSON)`, inherited unchanged; see
[Plans: postgres](../orm/13-observability-and-resilience.md#plans-postgres). PGlite has one session, so the EXPLAIN
cannot run beside an open transaction: never await `explain()` inside one. It fails with the acquire timeout, or never
settles when session settings apply.

## Snapshots

`driver.dumpDataDir()` returns a tarball of the whole database as a `Blob` (about 48 MB for an empty one); a connection
with `Options.LoadDataDir` starts from a copy of it. It waits for the session, so never await it inside a transaction,
and throws `OrmException` on a connection that is not connected. With `Options.Shared` it dumps every schema of the
instance. `@spinajs/testing-orm` builds its per-test databases this way.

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
instance wait for it, up to `Pool.AcquireTimeout`. The wait limit is that of the connection
that created the instance.

An instance no connection holds closes after `SHARED_IDLE_CLOSE_MS` (1000 ms), and that timer does not keep the process
alive. An open instance does, so disconnect its connections or dispose the app.

| Export | What it does |
| --- | --- |
| `execOnSharedPglite(name, sql)` | Runs SQL without values on an open instance, eg. to drop a test's schema. Resolves `false`, and runs nothing, when no instance of that name is open |
| `acquireSharedPglite(name, acquireTimeout)` | Opens or joins the instance and resolves with `{ pool, release }`. Hold it to keep one instance open across test files that are more than a second apart. Call `release()` once; until then the instance stays open |

```ts sample
import { acquireSharedPglite } from '@spinajs/orm-pglite';

let release: () => void;

/** mocha root hooks: one PGlite start for the whole run. */
export const mochaHooks = {
  async beforeAll() {
    ({ release } = await acquireSharedPglite('tests', 10000));
  },
  afterAll() {
    release();
  },
};
```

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

## Extending the driver

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| PGlite driver | `'orm-driver-pglite'`, new instance per connection, registered by the import | `PgliteOrmDriver` | none shipped | Subclass with an `@Injectable('<string>')` of its own and use that string in `Driver`; or `DI.register(MyDriver).as('orm-driver-pglite')` before the `Orm` resolves. |
| Compilers, converters, quoters | the tokens of the postgres driver, in `driver.Container` | the postgres driver's | | Register after `super.resolve()`; see [What the driver registers](../orm-postgres/06-extending-the-driver.md#what-the-driver-registers). |

`PgliteOrmDriver` overrides `connect()`, `disconnect()`, `resolve()`, `supportedFeatures()`, `isRetryableError()`,
`executeStreamOnDb()` and `optionsForSchemas()` of `PostgresOrmDriver`, and adds `dumpDataDir()`. The members that build
a `pg` pool (`poolConfig()`, `openDedicatedClient()`) are not used: they
would connect to a server.

### Driver: custom implementation

Override `connect()` to prepare the database before the first migration or query. There is one session, so a `SET` made
there holds for every statement; with `Options.Shared` it holds for every connection on the instance.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';

/** The production server has the uuid-ossp extension; PGlite does not, and the migrations call its function. */
@Injectable('orm-driver-pglite-uuid')
@NewInstance()
export class UuidPgliteDriver extends PgliteOrmDriver {
  public async connect(): Promise<OrmDriver> {
    await super.connect();
    await this.schema().raw(`CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()'`);

    return this;
  }
}
```

### The pool adapter

The postgres driver talks to a `pg.Pool`. These exports give it one over a PGlite session. An application does not need
them; a test that opens PGlite itself may.

| Export | What it is |
| --- | --- |
| `PglitePool(db, parsers, acquireTimeout)` | One client at a time, in request order. `connect(searchPath?)`, `dumpDataDir()`, `end()`; `totalCount` is always 1, `idleCount` is 0 or 1, `waitingCount` is the queue. `poolMetrics()` reads these |
| `PglitePoolView(pool, searchPath, onEnd)` | One connection's handle on a shared `PglitePool`: every lease runs in its search path, and `end()` lets go instead of closing |
| `PglitePoolClient` | One lease: `query(text, params?)` and `release(destroy?)`. A second `release()` throws. `release(true)` or `release(err)` rolls the session back |
| `PgliteQueryResult` | What `query()` resolves with: `rows`, `rowCount`, `command`, `fields`. Several statements without values resolve with one result each |
| `pgCompatibleParsers(db)` | The postgres driver's type parsers in PGlite's form, for every built-in type and for the arrays of your own types |

## Related packages

- [`@spinajs/orm-postgres`](../orm-postgres/README.md): the driver this one extends, for a server.
- [`@spinajs/testing-orm`](../testing-orm/README.md): `createTestDatabase()`, a PGlite schema or snapshot per test.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): the other in-process database.
- [`@spinajs/orm`](../orm/README.md): models, query builders, transactions and migrations.
