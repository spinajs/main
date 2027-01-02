# `@spinajs/orm-mssql`

The Microsoft SQL Server driver for [`@spinajs/orm`](../orm/README.md). It runs your models, queries and migrations through the `mssql` package and writes them in T-SQL: `MERGE` upserts, `OFFSET ... FETCH` paging, `[bracket]` quoting and `DATETIMEOFFSET` instants.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-mssql @spinajs/log
```

Importing the package registers the driver as `orm-driver-mssql`. Import `@spinajs/log` once as well: `Orm` needs a registered logger to boot.

## Features

| Feature | What it does |
| --- | --- |
| [Connection](01-configuration.md) | Set the pool, TLS, timeouts and schema; look up the connection check and migration lock |
| [Executing statements](02-executing-statements.md) | Run raw T-SQL, stream rows, catch mapped errors; write a retry of your own |
| [Transactions](03-transactions.md) | Group statements in one transaction, pick an isolation level, nest with savepoints |
| [Inserts and upserts](04-inserts-and-upserts.md) | Read the key of a one-row model insert, upsert one row with `MERGE`, skip a duplicate |
| [Query dialect](05-query-dialect.md) | See the T-SQL of paging, sorting, long lists, set search, locks and recursive queries |
| [Schema dialect](06-schema-dialect.md) | Look up column types; change tables, views and databases; see what is refused |
| [Value conversion](07-value-conversion.md) | See how datetimes are written and how `BIGINT`, `DECIMAL` and JSON columns are read |
| [Extending the driver](08-extending-the-driver.md) | Write a driver subclass that replaces one class, for one connection or for all |
| [Recipes](recipes/README.md) | Step-by-step guides: connect, read keys and upsert, write migrations for SQL Server |

## Quick start

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import '@spinajs/log';
import '@spinajs/orm-mssql';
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
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'app',
            Options: { Schema: 'dbo', TrustServerCertificate: true },
          },
        ],
      },
    });
  }
}

export async function bootstrap(): Promise<Orm> {
  // fails on pending migrations: run `npx spinajs migrate-up` first
  return await DI.resolve(Orm);
}
```

## Not in this package

It does not map every column type: a type without a T-SQL form keeps the MySQL spelling, so pick from the list in [Schema dialect](06-schema-dialect.md#column-types). It never retries a statement. It does not support `INSERT OR REPLACE`, scheduled events or table clones.

## At a glance

| Behaviour | SQL Server |
| --- | --- |
| Driver string | `orm-driver-mssql` |
| Identifier quoting | `[brackets]`; every backtick is removed before a statement is sent |
| `RETURNING` | Not supported: `returning()` throws `NotSupported` |
| Keys of a batch insert | None: a model gets its key only from [a one-row insert](04-inserts-and-upserts.md#inserted-keys) |
| Upsert | `MERGE ... WITH (HOLDLOCK)`, one row: several rows throw `NotSupported` |
| Insert or ignore | `INSERT` in `TRY ... CATCH`, one row: several rows throw `OrmException` |
| Isolation levels | All four |
| Retries | None: a dropped connection fails the statement |
| DDL in a transaction | Rolls back with the transaction |
| Datetime columns | `DATETIMEOFFSET(3)`, written as ISO 8601 in UTC |
| `BIGINT` and `DECIMAL` read back | `BIGINT` as a string; `DECIMAL` as a number, rounded past 2^53 |
| `driver.clock().now()` | `SYSDATETIMEOFFSET()` |
| Set membership, `whereInSet()` | `CHARINDEX` |
| Bound values per statement, `MaxBindings` | `2000`, and at most `1000` rows; a larger insert is split into several statements |
| Errors | `UniqueViolation`, `ConstraintViolation`, `DataException` or `LockTimeout` by error number, else `OrmException` |
| Scheduled events | Not supported: `createEvent()` and `dropEvent()` throw `MethodNotImplemented` |
| Views | `OR ALTER`, plain `CHECK OPTION`; no `IF NOT EXISTS`, `TEMPORARY`, `ALGORITHM` or `SQL SECURITY` |

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, builders, connections and transactions this driver serves.
- [`@spinajs/orm-sql`](../orm-sql/README.md): `SqlDriver` and the shared compilers this driver extends; [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md) covers the subclassing pattern for every driver.
- `@spinajs/di`: the container every token here is registered in.
- `@spinajs/configuration`: where `db.Connections` is read from.
