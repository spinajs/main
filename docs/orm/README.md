# `@spinajs/orm`

The SpinaJS ORM. You declare a table as a class with decorators, then query it, follow its relations, save changes in a transaction and change its schema with migrations. A driver package for your database sends the SQL.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-sqlite
```

Pick the driver package of your database: `@spinajs/orm-sqlite`, `@spinajs/orm-mysql`, `@spinajs/orm-postgres`, `@spinajs/orm-pglite` or `@spinajs/orm-mssql`. `Orm` needs a registered logger to boot: with the MySQL or the SQL Server driver, install and import `@spinajs/log` as well.

## Features

### Models and relations

| Feature | What it does |
| --- | --- |
| [Connections](01-connections.md) | Configure your databases, boot `Orm` and choose the connection of each model |
| [Models](02-models.md) | Map a table to a class: keys, timestamps, soft delete, hidden columns, indexes |
| [Relations](06-relations.md) | Link models, load them with `populate()`, filter by them and change their members |
| [Converters and hydration](04-converters-and-hydration.md) | Convert column values between database and JS; fill models from request data |
| [Discrimination maps](14-discrimination-maps.md) | Load the rows of one table as different model classes, chosen by a column value |
| [Metadata models](15-metadata-models.md) | Store free-form key/value data of a model in a table of its own |
| [JSON schema](11-json-schema.md) | Get a request and a response JSON schema of each model, built from its table |
| [Model columns from the manifest](23-manifest-model-source.md) | Take column types from the build manifest at boot; needs manifest mode `require` |

### Queries

| Feature | What it does |
| --- | --- |
| [Model API](03-model-api.md) | Read and write rows with static methods, or save and delete one loaded model |
| [Query builder](05-query-builder.md) | Build a select: columns, aggregates, joins, sorting and limits; run it with `await` |
| [Filtering](28-filtering.md) | Choose rows by comparisons, lists, groups, sub-queries and literal text search |
| [Differences between databases](33-database-differences.md) | See where one query gives other rows or another order per driver, and get one result |
| [Query middlewares](30-query-middlewares.md) | Write code that runs around each statement, such as a tenant filter or an audit |
| [Scopes and builder extensions](16-scopes-and-builder-extensions.md) | Write your own query methods, for one model or for a whole kind of builder |
| [SQL helpers](17-sql-helpers.md) | Write raw SQL with bindings, match composite keys, insert and purge in batches |
| [Typed queries](18-typed-queries.md) | Have the compiler reject wrong columns and values; needs strict mode, set per package |
| [Streams](20-streams.md) | Read a large result in batches without holding it in memory |
| [Keyset pagination](21-keyset-pagination.md) | Page with `next` and `previous` cursors that stay right while rows are added |

### Writes and transactions

| Feature | What it does |
| --- | --- |
| [Insert, update and delete](29-insert-update-and-delete.md) | Insert many rows, upsert, and change or delete rows by condition without loading them |
| [Transactions](08-transactions.md) | Commit or roll back several writes together, with savepoints and isolation levels |
| [Unit of work](07-unit-of-work.md) | Save a model and its related models in one call; writes only what changed |
| [Optimistic locking](22-optimistic-locking.md) | Refuse to overwrite a row someone else changed; needs a `@Version()` column |
| [Model hooks](26-model-hooks.md) | Write code that runs before and after a model's writes, and after its loads |
| [Write capture](25-write-capture.md) | Write an observer that gets the rows a model write reaches, before and after it |

### Schema

| Feature | What it does |
| --- | --- |
| [Schema builder](09-schema-builder.md) | Create and alter tables, columns, indexes, foreign keys and views; events on MySQL |
| [Row level security](32-row-level-security.md) | Write policies that filter rows per role and switch them on; PostgreSQL and PGlite only |
| [Migrations](10-migrations.md) | Write ordered schema changes and seed data, per connection and environment |
| [Running migrations](31-running-migrations.md) | Apply migrations as a deploy step, roll back, seed, recover from a failed run |
| [Schema diff](19-schema-diff.md) | Compare your models with a live database and get the changes it is missing |

### Operations and internals

| Feature | What it does |
| --- | --- |
| [Observability and resilience](13-observability-and-resilience.md) | Watch connections and pools; opt-in slow query log; some drivers retry lost connections |
| [Read replicas](24-read-replicas.md) | Send model selects to read-only copies of the database, writes to the primary |
| [Query result cache seams](27-query-result-cache.md) | Write a cache for query results on the port and accessors the ORM provides |
| [Session settings](34-session-settings.md) | Write a provider that tells PostgreSQL who is asking, for row level security |
| [Architecture](12-architecture.md) | Follow a query from the builder to SQL, and change how a dialect writes it |
| [Recipes](recipes/README.md) | Step-by-step guides, from a first model to migrations |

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

## Not in this package

It contains no SQL and opens no database connection by itself: the driver package does both. It caches no query results; [`@spinajs/cache-orm`](../cache-orm/README.md) does. The commands that run migrations, such as `npx spinajs migrate-up`, are in [`@spinajs/orm-cli`](../orm-cli/README.md).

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
