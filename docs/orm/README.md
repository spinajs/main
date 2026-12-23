# `@spinajs/orm`

The core ORM: models declared with decorators, a fluent query builder, relations, a unit of work with dirty tracking, transactions, a schema builder and migrations.

It contains **no SQL** and talks to no database on its own. Statements and compilers are abstract; a dialect driver (`@spinajs/orm-sqlite`, `@spinajs/orm-mysql`, `@spinajs/orm-postgres`, `@spinajs/orm-pglite` or `@spinajs/orm-mssql`, built on `@spinajs/orm-sql`) supplies them.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-sqlite
```

Pick the driver package for your database.

## Features

| Feature | What it does |
| --- | --- |
| [Connections](01-connections.md) | Boots `Orm`, opens the configured connections, checks for pending migrations, binds models to the connections and reads their table info |
| [Models](02-models.md) | Declares a model class over a table: primary keys, timestamps, soft delete, archiving, hidden and guarded columns, column SQL specs and indexes |
| [Model API](03-model-api.md) | Static and instance methods on `ModelBase`: get, find, where, insert, upsert, update, destroy, clone, scopes, and the errors they throw |
| [Converters and hydration](04-converters-and-hydration.md) | Converts column values between the database and JS, maps rows to models and back, and takes request data with `fill()` |
| [Query builder](05-query-builder.md) | Builds select, insert, update and delete queries, and hooks query and model middleware |
| [Streams](20-streams.md) | `query.stream()`: reads a large result in batches, hydrated and populated per batch, from a server-side cursor or by keyset |
| [Keyset pagination](21-keyset-pagination.md) | `query.paginate()`: stable pages with opaque `next`/`previous` cursors, in any mix of directions |
| [Optimistic locking](22-optimistic-locking.md) | `@Version()`: update, destroy and save match the version the model was read at, `OptimisticLockError` (HTTP 409) otherwise |
| [Read replicas](24-read-replicas.md) | `Replicas` per connection: model selects on healthy replicas, writes and transactions on the primary, read-your-writes per request |
| [Write capture](25-write-capture.md) | `WriteObserver`: the rows an insert, update or delete reaches, read once before and once after the statement for every observer that asks, in one transaction; `db.WriteCapture.MaxRows` |
| [Model hooks](26-model-hooks.md) | Code before and after a model's inserts, updates, archives and deletes and after its loads: method decorators, `@ModelHooks()`, app-wide `ModelHook` |
| [Query result cache seams](27-query-result-cache.md) | What a query cache plugs into: the `QueryResultCache` port, the select a populate came from, the session settings in scope, the read accessors a cache describes a select with, what a write changed, the tables a transaction has written, principal-scoped statements |
| [Typed queries](18-typed-queries.md) | Checks column names, values and result shapes at compile time; strict mode is opt-in per package |
| [Scopes and builder extensions](16-scopes-and-builder-extensions.md) | Adds your own methods to query builders: per-model scopes, prototype extensions, builder subclasses |
| [SQL helpers](17-sql-helpers.md) | Dialect expressions (`SqlExpressions`), affected rows, duplicate keys, SQL fragments, typed raw SQL (`sql<Row>` and `executeSql`, checked by `spinajs doctor` and the `typed-sql` ESLint rule), composite-key `IN`, chunked writes and purges for stores that use a connection directly |
| [Relations](06-relations.md) | Declares belongs-to, one-to-many, many-to-many, recursive and custom relations, populates them, queries by them and changes their members |
| [Unit of work](07-unit-of-work.md) | Saves a model graph in dependency order with dirty tracking, an identity map and orphan policies |
| [Transactions](08-transactions.md) | Runs queries and saves atomically, with isolation levels and shared table locks |
| [Schema builder](09-schema-builder.md) | Creates and alters tables, columns, indexes, foreign keys, views, events and databases |
| [Migrations](10-migrations.md) | `OrmMigrator`: orders, locks and runs migrations and their seeds from `npx spinajs migrate-up`, re-reads the touched models; the boot check (`OrmMigrationGuard`, `db.MigrationCheck`); `resolveMigrationTool()`; `migrateTestDatabase()` |
| [JSON schema](11-json-schema.md) | Builds a request and a response JSON schema of every model from its table |
| [Architecture](12-architecture.md) | How a query becomes SQL, and the extension points a dialect driver implements |
| [Observability and resilience](13-observability-and-resilience.md) | Pool metrics, connection state and retry with backoff |
| [Discrimination maps](14-discrimination-maps.md) | Hydrates rows of one table into different model subclasses by a discriminator column |
| [Metadata models](15-metadata-models.md) | Free-form key/value data of a model in a table of its own, read and written by key |
| [Session settings](34-session-settings.md) | Sets values on the database session (a tenant, a principal) for the statements of a transaction |
| [Schema diff](19-schema-diff.md) | Compares the schema the models declare with a live database: partial models, unmanaged columns, what is compared, `MIG0xx` codes |
| [Model columns from the manifest](23-manifest-model-source.md) | `db.Models.Source = 'manifest'`: no `tableInfo()` merge at boot, drift checks for declared columns, converters by family |

## Quick start

```ts sample
import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('sqlite')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Number: string;

  public Status: string;

  @CreatedAt()
  public CreatedAt: DateTime;
}

export async function latestUnpaidInvoices(): Promise<Invoice[]> {
  return await Invoice.where('Status', 'unpaid').orderByDescending('CreatedAt').take(50);
}
```

Boot `Orm` and configure the `sqlite` connection first: see [Connections](01-connections.md).

## Recipes

Step-by-step solutions for common tasks, from a first model to migrations: see [orm recipes](recipes/README.md).

## Related packages

- [`@spinajs/orm-sql`](../orm-sql/README.md): dialect-neutral SQL statements, compilers and the `SqlDriver` base class.
  - [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md): write a driver package for another database.
  - [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md): change one compiler or statement of a shipped driver.
  - [Injecting your own builders](../orm-sql/09-injecting-your-own-builders.md): replace query builders through DI.
  - [Query compilers](../orm-sql/02-query-compilers.md): how builders become SQL, and custom compilers.
  - [Statements](../orm-sql/03-statements.md): the SQL fragments builders collect, and custom statements.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): SQLite driver.
- [`@spinajs/orm-mysql`](../orm-mysql/README.md): MySQL driver.
- [`@spinajs/orm-postgres`](../orm-postgres/README.md): PostgreSQL driver.
- [`@spinajs/orm-pglite`](../orm-pglite/README.md): PostgreSQL in the process (PGlite), for tests and local use.
- [`@spinajs/orm-mssql`](../orm-mssql/README.md): Microsoft SQL Server driver.
- [`@spinajs/orm-history`](../orm-history/README.md): row history of a model.
- [`@spinajs/intl-orm`](../intl-orm/README.md): translated columns.
- [`@spinajs/testing-orm`](../testing-orm/README.md): a database for tests.
- [`@spinajs/orm-http`](../orm-http/README.md): loads models from request arguments, declarative filtering and DTO fields resolved to entities.
