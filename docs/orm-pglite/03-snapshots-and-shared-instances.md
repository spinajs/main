# Snapshots and shared instances

A test run can start each database as a copy of a migrated one, or run many schemas on one PGlite instance. The first saves the migrations and seeds of each test, the second the start of PGlite.

## Snapshots

`driver.dumpDataDir()` returns a tarball of the whole database as a `Blob` (about 48 MB for an empty one); a connection
with `Options.LoadDataDir` starts from a copy of it. It waits for the session, so never await it inside a transaction,
and throws `OrmException` on a connection that is not connected. With `Options.Shared` it dumps every schema of the
instance. `@spinajs/testing-orm` builds its per-test databases this way.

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

## Related

- [Test databases](../testing-orm/01-test-databases.md): `createTestDatabase()`, which does either of these for you.
- [Start each test from a migrated snapshot](recipes/03-start-tests-from-a-snapshot.md): the steps for `dumpDataDir()` and `LoadDataDir`.
- [Test against PostgreSQL without a server](recipes/02-test-without-a-postgres-server.md): a schema per test on a shared instance.
