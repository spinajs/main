# `@spinajs/orm-mssql`

The Microsoft SQL Server driver for [`@spinajs/orm`](../orm/README.md). `MsSqlOrmDriver` extends `SqlDriver` from [`@spinajs/orm-sql`](../orm-sql/README.md), sends statements through the `mssql` package, and registers the T-SQL compilers, quoters and converters a connection needs.

Column types it does not map to T-SQL keep the shared MySQL spelling (see [Schema dialect](06-schema-dialect.md)).

## Install

```sh
npm install @spinajs/orm @spinajs/orm-mssql
```

## Features

| Feature | What it does |
| --- | --- |
| [Connection and configuration](01-configuration.md) | Registers the `orm-driver-mssql` driver; connection keys, the `mssql` pool, TLS options, `ping()`, `openDedicatedPool()`, the migration lock, `schema().tableInfo()` |
| [Executing statements](02-executing-statements.md) | `executeOnDb()`: backtick stripping, `?` to `@p0` rewriting with `toNamedParameters()`, raw `Date` parameters, result shapes per `QueryContext`, `executeStreamOnDb()`, error mapping with `mapMsSqlError()`, retries |
| [Transactions](03-transactions.md) | Four isolation levels, `SAVE TRANSACTION` savepoints, row and table locks, deadlocks, `IMsSqlTransactionContext` |
| [Inserts and upserts](04-inserts-and-upserts.md) | `OUTPUT inserted.<key>` keys, `MsSqlServerResponseMapper`, `MERGE` upserts, no `INSERT IGNORE` or `INSERT OR REPLACE`, batches split by `MaxBindings` / `MaxInsertRows` |
| [Query dialect](05-query-dialect.md) | Bracket quoting, three-part table names, `OFFSET ... FETCH`, multi-column `ORDER BY`, `DELETE TOP (n)`, `OPENJSON` for long `whereIn()` lists, `CHARINDEX` set membership, `NVARCHAR(4000)` text casts, `SYSDATETIMEOFFSET()` for `now()`, `N'...'` literals |
| [Schema dialect](06-schema-dialect.md) | `CREATE TABLE`, `IDENTITY(1,1)`, `DATETIMEOFFSET(3)` instants, column type spelling, `exact()` columns, UTC column defaults, `ALTER TABLE` / `ALTER COLUMN` / `sp_rename`, databases, views, table existence, unsupported schema features |
| [Value conversion](07-value-conversion.md) | `IsoDatetimeValueConverter`: `Date`, luxon `DateTime` and datetime strings as ISO 8601 in UTC; how `BIGINT`, `DECIMAL` and JSON columns read |
| [Extending the driver](08-extending-the-driver.md) | Every DI token the driver registers, how to subclass `MsSqlOrmDriver`, replace one token, or replace the driver everywhere |

## Recipes

Step-by-step guides for common tasks, from connecting with TLS to generated keys, `MERGE` upserts and T-SQL migrations: [orm-mssql recipes](recipes/README.md).

## Quick start

Register the driver and point a connection at it.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

export async function bootstrap() {
  DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
  return await DI.resolve(Orm);
}
```

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'mssql',
        Connections: [
          {
            Name: 'mssql',
            Driver: 'orm-driver-mssql',
            Host: '127.0.0.1',
            User: 'sa',
            Password: 'Str0ng!Passw0rd',
            Database: 'app',
            Options: { Schema: 'dbo', TrustServerCertificate: true },
          },
        ],
      },
    });
  }
}
```

## At a glance

| Behaviour | MSSQL |
| --- | --- |
| Driver string | `orm-driver-mssql` |
| `ServerResponseMapper` | `MsSqlServerResponseMapper`, reads the keys `OUTPUT` returned |
| `RETURNING` | Not supported: `returning()` throws `NotSupported` |
| Batch key backfill | Not supported: a multi-row insert reports no keys (see [Inserts and upserts](04-inserts-and-upserts.md)) |
| Batch limits | `MaxBindings` `2000`, `MaxInsertRows` `1000`: a larger insert is split into several statements |
| Long `whereIn()` | More than 200 strings or numbers bind as one JSON parameter read with `OPENJSON(?)` |
| `driver.clock().now()` | `SYSDATETIMEOFFSET()` |
| Datetime columns | `dateTime()` / `timestamp()` create `DATETIMEOFFSET(3)`; values are written as ISO 8601 in UTC |
| `BIGINT` columns | Read as a string; `@Int64()` picks the type |
| Database errors | `UniqueViolation` (2627, 2601), `ConstraintViolation` (515, 547), `DataException` (a value the column cannot take), else `OrmException` |
| Retries | None: a dropped connection fails the statement |
| Statements inside one transaction | One at a time, in call order, also when started together |
| `INSERT IGNORE`, `INSERT OR REPLACE` | Throw `OrmException` |
| Upsert | `MERGE ... WITH (HOLDLOCK)` on the unique columns (the primary key when none is unique), one row per statement: several rows throw `NotSupported` |
| Paging | `OFFSET ? ROWS FETCH NEXT ? ROWS ONLY`; `ORDER BY (SELECT NULL)` when the query has no sort |
| Column changes | `ALTER COLUMN` for type, collation and nullability; renames through `sp_rename`; no `AFTER` |
| Multi-column `ORDER BY` | Every sort is rendered |
| Identifier quoting | `[brackets]`; every backtick is stripped before sending |
| Alias separator | `#` |
| Table naming | `[database].[schema].[table]` |
| Isolation levels | All four |
| Scheduled events | Not supported: `createEvent()` / `dropEvent()` throw `MethodNotImplemented` |

## Testing

Unit and live tests share one folder. Run one unit file, which needs no server, from `packages/orm-mssql`:

```sh
npx mocha --config ../orm-sqlite/.mocharc.json test/errors.test.ts
```

The package's own `.mocharc.json` holds a `spec` glob, so `npx mocha test/errors.test.ts` runs every file.

The live tests connect to `localhost:1433` as `sa`, database `test`. Most of them skip themselves when no server answers; `test/mssql.test.ts` fails:

```sh
docker compose --profile test up -d mssql mssql-init
cd packages/orm-mssql && npm test
```

CI runs the folder against a SQL Server 2022 service on every pull request that touches `orm`, `orm-sql` or `orm-mssql`
(`.github/workflows/orm-mssql.yml`), without `test/mssql.test.ts`, which needs a table on a fresh database before it
creates it.

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, builders, connections and transactions this driver serves.
- [`@spinajs/orm-sql`](../orm-sql/README.md): `SqlDriver` and the shared compilers this driver extends; [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md) covers the subclassing pattern for every driver.
- `@spinajs/di`: the container every token here is registered in.
- `@spinajs/configuration`: where `db.Connections` is read from.
