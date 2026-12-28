# Schema mode: a schema per tenant

A model declared `@Tenant({ isolation: 'schema' })` has one table in every tenant's schema and none in the shared
schema. Inside a tenant the ORM runs every statement of that model's connection on a connection of the tenant, whose
`search_path` is the tenant's schema followed by the shared ones. It needs a connection whose ORM driver answers
schema lookups: PostgreSQL (`@spinajs/orm-postgres`), or PGlite (`@spinajs/orm-pglite`) with `Options.Shared`.

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Orm
  participant Router as TenantConnectionRouter
  participant Registry as TenantRegistry
  participant DB
  App->>Orm: Invoice.where(...) inside runInTenant('acme')
  Orm->>Router: route(Invoice, 'default')
  Router-->>Orm: 'default@acme' (registered on first use, closed)
  App->>Orm: await the query
  Orm->>Registry: get('acme'), on the base connection
  Registry-->>Orm: placement { kind: 'schema', schema: 't_acme' }
  Orm->>DB: connect, SET search_path TO "t_acme", "public"
  Orm->>DB: SELECT ... FROM "invoice"
```

- `TenantConnectionRouter` is the Orm's `ConnectionRouter`. It routes only connections that hold a schema-mode model,
  and only inside a tenant scope. With no scope and inside `runAcrossTenants()` every lookup gets the base connection.
- The tenant connection is named `<connection Name>@<tenant id>`. It opens on its first statement. After
  `tenancy.orm.idleCloseMs` without use its pool closes; the connection stays registered, counts toward
  `tenancy.orm.maxOpenPlacements`, and its next statement opens it again, reading the registry again.
- The tenant's schema is `TenantRecord.placement.schema`, read from the tenant registry each time the connection
  opens. The schema must exist, must not be one of the base connection's own schemas, and must hold every
  schema-mode table of that connection: a missing one would resolve to a shared table of the same name.
- The package creates no tenant schema: provision the schema and run its migrations before the tenant's first
  statement.

## Which connections serve schema mode

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/orm-postgres';   // tests on PGlite: '@spinajs/orm-pglite'
```

`@spinajs/tenancy-orm` holds the tenant rules of schema mode and asks the ORM driver of the base connection for what
only the database knows. The driver package of the connection is all schema mode needs.

| `OrmDriver` method | What `tenancy-orm` asks |
| --- | --- |
| `schemas()` | the schemas the base connection reads, in order |
| `optionsForSchemas(schemas, options)` | the options of a connection that reads `schemas`, in that order |
| `schema().schemaExists(schema)` | whether the tenant's schema exists, before the tenant connection opens |
| `schema().tablesIn(schema)` | the tables of a schema: the tenant's must hold every schema-mode table, a shared one none of them |

| Driver | `schemas()` | `optionsForSchemas()` |
| --- | --- | --- |
| PostgreSQL | `Options.Schema` as a list; `['public']` when it names none | the options with `Options.Schema` set to the list, sent as `SET search_path TO ...` |
| PGlite | as PostgreSQL | as PostgreSQL when the options name `Options.Shared`; otherwise `NotSupported`: an instance of its own cannot be opened a second time |
| MySQL, MSSQL, SQLite | `NotSupported` | `NotSupported` |

A `NotSupported` from `schemas()` or `optionsForSchemas()` becomes the refusal of schema isolation on that connection:

```text
NotSupported: tenancy-orm: connection default, which uses orm-driver-sqlite, cannot serve schema isolation: driver SqliteOrmDriver cannot list the schemas it reads (TEN006)
```

Both are asked when a tenant connection is registered (the first lookup inside a tenant) and when the columns of the
schema-mode models are read, so a PGlite connection without `Options.Shared` is refused there too. Another database
serves schema mode once its ORM driver implements the two methods.

## Declaring a placed model

```ts
@Connection('default')
@Model('invoice')
@Tenant({ isolation: 'schema' })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Total: number;

  @BelongsTo(User, 'user_id', 'Id')
  public User: SingleRelation<User>;
}

@Migration('default', { PerPlacement: true })
export class Invoice_2026_12_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('invoice', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('Total');
      t.int('user_id');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('invoice');
  }
}
```

- No tenant column is needed, and none is added to a statement: the table holds one tenant's rows.
- `rls: true` is refused for a schema-mode model.
- `tenancy.orm.isolation: 'schema'` makes schema mode the default of `@Tenant()`; a model can still say `'row'`.
- Mark the migration `PerPlacement: true`. Unmarked, `migrate-up` creates the table in the shared schema, and the
  ORM refuses to read the model's columns.

## Using it

```ts
await runInTenant('acme', async () => {
  const invoices = await Invoice.where('Total', '>', 0).populate('User');   // User is a shared table

  await Invoice.transaction(async () => {                                   // one transaction over both
    await new AuditNote({ Text: 'paid' }).insert();
    await new Invoice({ Total: 100, user_id: 1 }).insert();
  });
});

await forEachTenant(async () => {
  await Invoice.count();
});
```

## What is refused

| Statement | Error |
| --- | --- |
| a schema-mode model with no tenant scope, or inside `runAcrossTenants()`, also when another model's select joins it (`populate()` of a to-one relation) | `TenantRequired` when it runs; building and printing the query work |
| `.acrossTenants(reason)` on a schema-mode model | `InvalidOperation`; use `forEachTenant()` |
| a query built inside tenant A and awaited inside tenant B, with no scope, or in the all-tenants scope | `TenantMismatch`, also for a shared model and a builder without a model |
| a schema-mode query built with no scope and awaited inside a tenant | `TenantRequired` |
| a change of tenant scope inside a transaction on a tenant connection | `TenantSwitchDenied` |
| a statement inside a tenant while a transaction is open on the base connection (a driver kept from boot) | `InvalidOperation`: "... they would commit apart" |
| a tenant the registry does not know | `TenantUnavailable` at the first statement |
| a tenant without `placement` | `InvalidOperation` at the first statement, also for a shared model on that connection |
| a tenant whose `placement.schema` does not exist, or is a schema of the base connection (such as `public`) | `InvalidOperation` each time its connection would open. A schema dropped while its tenant connection is open is not noticed until that connection opens again: remove the connection (`orm.removeConnection()`) before dropping the schema |
| a tenant whose schema lacks a schema-mode table of the connection | `InvalidOperation` "... is missing in schema ..." each time its connection would open |
| the read of the columns, when a schema-mode table also exists in the shared schema | `InvalidOperation` naming `PerPlacement` |
| the first insert or update on a schema-mode model built before the columns were read | `InvalidOperation` once: "... they are read now, run the statement again" |
| a schema-mode model on a connection whose driver cannot list its schemas (MySQL, MSSQL, SQLite), or a PGlite connection without `Options.Shared` | `NotSupported` (`TEN006`): "connection ..., which uses ..., cannot serve schema isolation: <the driver's message>" at the first lookup inside a tenant and at the read of the columns |
| one more tenant connection than `tenancy.orm.maxOpenPlacements` while every one is busy | `RuntimeConnectionLimit` |

A schema-mode model that is also an `@AccessResource` is not refused yet. Authz keeps its tables in the shared
schema and cannot tell apart two tenants' rows with the same id: do not combine the two.

## What stays on the shared connection

- Code that holds a driver from `Orm.Connections.get(name)` is not routed. The framework's own control-plane tables
  are read that way (audit rows, authz stores, configuration, durable steps, workflow claims, heartbeats and releases): they stay in the shared
  schema, and their statements run outside a tenant's transaction.
- `queue.emit()` inside a tenant's transaction writes its outbox row in that transaction, so the message commits or
  rolls back with the tenant's rows (the outbox looks its connections up through the router on every emit).
- When `db.Aliases.workflow` names the connection of the tenant's models, a workflow of a tenant runs on the tenant
  connection: a transactional step's writes, its journal row and its fence commit in one transaction there, and the
  instance's status writes run there as separate statements. Claims, heartbeats and releases stay on the base
  connection. With `workflow` on another connection, a step's model writes commit apart from its journal row.
- In your own code resolve the connection inside the scope (`ormConnection('default')`, `Model.driver()`,
  `Model.transaction()`): a driver you looked up at boot and kept in a field is the base connection.
- Schema mode separates tenants by the search path, not by database permissions: a tenant connection uses the
  base connection's role, which can read every schema. Model queries never name a schema, but raw SQL
  (`executeSql()`, `driver.execute()`, `RawQuery`) that writes `"t_globex".invoice` reads another tenant's table from
  inside `acme`. Keep tenant schema names out of request input.
- A table of a tenant schema hides a shared table of the same name: the search path finds the tenant's first. Create
  only the tables of `PerPlacement` migrations in a tenant schema.
- Inside a tenant there are no read replicas: every read goes to the tenant connection, on the primary.

## Columns of a placed model

The ORM reads a model's columns from its table. A placed table is in no shared schema, so the columns are read once per
process from a tenant schema: at boot from the first active tenant with a placement, or when the first tenant
connection opens. A select waits for the read. Call `refreshPlacedColumns(schema)` after the tenant schemas were
migrated: while it reads, statements keep running on the old columns, and a failed refresh keeps them. All tenants
are assumed to have the same columns. The read refuses a schema-mode table in the shared schema.

| Function | What it does | When to call it |
| --- | --- | --- |
| `refreshPlacedColumns(schema)` | reads the columns again from `schema` | after a migration changed the tenant tables |
| `warmPlacedColumns(orm)` | reads them from the first active tenant with a placement; nothing when there is none | the package calls it when the Orm resolves; a CLI can call it after migrating |
| `placedModels(orm)` | the schema-mode models of the Orm | tooling |
| `tenantRouter()?.columnsKnown(orm)`, `readColumns(orm, schema, force?)`, `readColumnsOf(orm, tenant)` | whether the columns were read in this process; the read behind the functions above, once per Orm, again with `force`, or from a tenant's schema | tooling and tests; otherwise prefer the functions above |

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `tenancy.orm.isolation` | `'row'` | the mode of a `@Tenant()` model that names none |
| `tenancy.orm.maxOpenPlacements` | `200` | at most this many tenant connections are registered; the least recently used idle one is removed for the next |
| `tenancy.orm.idleCloseMs` | `300000` | a tenant connection's pool is closed after this long without a statement; `0` keeps it open |
| `tenancy.orm.pool` | `{ Min: 0, Max: 2, IdleTimeout: 10000 }` | the pool of every tenant connection; a key set here wins, then these defaults; only `AcquireTimeout` comes from the base connection's `Pool` |

A tenant connection has the options of its base connection (driver, host, credentials) with its own name, search path
and pool. One process may hold up to `maxOpenPlacements x pool.Max` sockets for tenant connections, plus the base
connections' own pools. With the defaults that is 200 x 2 = 400 per process, above the `max_connections` of 100 a
PostgreSQL server has by default. Keep

```text
processes x (maxOpenPlacements x pool.Max + sum of the base connections' Pool.Max)  <  max_connections - reserved
```

for example `maxOpenPlacements: 40` with `pool.Max: 2` and a base `Pool.Max` of 10 is 90 sockets per process. A tenant
connection gives its idle sockets back after `pool.IdleTimeout`; when the cap is reached the least recently used idle
tenant connection is removed, and with none idle the request fails with `RuntimeConnectionLimit` instead of taking
the server down for every tenant.

Every transactional step and journal write of a tenant's workflow takes a socket from that tenant's pool. Size
`pool.Max` for the activations one tenant runs at once (up to `workflow.concurrency`): past the base `AcquireTimeout`
an activation ends without its journal write and runs again once its lease expires.

## Measured

`packages/tenancy-orm/test/measure/placements.measure.ts` (not part of the suite) opens a tenant connection for each of 500 schemas, with
the `tenancy.orm.pool` defaults and every connection kept registered:

```text
TD05 {"target":"pglite","schemas":500,"opened":500,"stoppedAt":"all tenants opened","openMsP50":17,"openMsP95":26,"openMsMax":51,"secondPassMs":2227,"registered":500,"serverConnections":0,"heapMb":123,"rssMb":849}
```

On one PGlite instance, opening a tenant connection (registry read, schema and table checks, search path, first select)
takes 17 ms at the median and 51 ms at most; 500 registered tenant connections hold 123 MB of heap. The PostgreSQL run is
pending: on a server it stops at half of `max_connections`, since every open tenant connection holds a socket until
its pool's `IdleTimeout` passes.

## See also

- [Tenant models](02-tenant-models.md): row mode.
- [Transactions](04-transactions.md): one tenant scope per transaction.
- [`@spinajs/orm`](../orm/README.md): the connection router, connections added at run time, migrations per placement.
