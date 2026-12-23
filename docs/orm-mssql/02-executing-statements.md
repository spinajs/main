# Executing statements

`MsSqlOrmDriver.executeOnDb()` sends one compiled statement to SQL Server. It removes backticks, renames `?` placeholders to `@p0`, `@p1`, ..., binds the values as `mssql` request inputs, and shapes the result by `QueryContext`. `toNamedParameters()` is the exported placeholder rewriter.

## How it works

1. `SqlDriver.execute(builder)` compiles the builder and calls `executeOnDb(expression, bindings, builder.QueryContext)`. See [`SqlDriver`](../orm-sql/01-sql-driver.md).
2. `executeOnDb()` removes every backtick from the statement text: `stmt.replaceAll('`', '')`.
3. It takes a new request. Inside `driver.transaction()`, `this.Transactions.Ambient` holds an `IMsSqlTransactionContext` and the request comes from its `transaction.request()`. Otherwise it comes from the pool: `this._connectionPool.request()`.
4. `toNamedParameters(stmt, params.length)` replaces the first `params.length` `?` placeholders with `@p0`, `@p1`, ... in order, skipping any `?` inside a `'...'` or `"..."` literal or a `[...]` identifier.
5. `SqlDriver.toDriverParams(params)` converts every `Date` and luxon `DateTime` parameter with the connection's `DatetimeValueConverter` (`IsoDatetimeValueConverter`), so a raw statement binds the same ISO 8601 UTC text a model writes. Other values pass unchanged.
6. Each value is bound with `req.input('p<i>', value)`. `mssql` infers the SQL type from the JavaScript value.
7. `req.query(statement)` runs it. A failure is not logged by the driver; `executeOnDb()` rejects with the error `mapMsSqlError()` builds (see [Errors](#errors)).
8. The result is shaped by context:

| `QueryContext` | `executeOnDb()` returns |
| --- | --- |
| `Update`, `Delete` | `{ RowsAffected: <last entry of result.rowsAffected> }` |
| `Insert`, and `Upsert` when the last result set has `INSERTED` | `{ RowsAffected: <INSERTED of the last result set>, LastInsertId: <ID of the last result set> ?? 0, Returning: [], InsertedKeys?: <the result set before the last one> }`; without `INSERTED` (a raw statement): `{ RowsAffected: result.rowsAffected[0], LastInsertId: result.recordset[0].ID ?? 0, Returning: [] }` |
| `Select`, `Upsert` without `INSERTED` (an upsert without a model), `Schema`, `Transaction`, other | `result.recordset`: the rows of the first result set, or `undefined` for a statement with none |

`LastInsertId` comes from the `SCOPE_IDENTITY()` value that the insert compiler selects as `ID` with `INSERTED`. `InsertedKeys` is there only for [the keys batch](04-inserts-and-upserts.md#the-keys-batch) of a one-row model insert or upsert, and only when its row reports `KEYS_EXACT = 1`: the rows of `OUTPUT inserted.<key columns>`, one per row written, or the statement's identity for a login without `SELECT` on the key.

`RowsAffected` is the count of the statement itself, on tables with triggers too. `result.rowsAffected` holds one count per statement that reports one, a trigger's statements included and before the statement's own: on a table with an `AFTER` trigger, its first entry is the count of the trigger's first statement. So an update or a delete reads the last entry, and an insert batch reports its own `@@ROWCOUNT` as `INSERTED`, read from the batch's last result set (a trigger can return result sets before it). Only a raw statement run with `QueryContext.Insert` and no `INSERTED` column falls back to `result.rowsAffected[0]`. A connection with `SET NOCOUNT ON` sends no counts at all, so an update or a delete then reports `RowsAffected: undefined`.

### Streaming rows

`executeStreamOnDb(stmt, params, { batchSize })` is the cursor behind [`stream()`](../orm/20-streams.md) outside a transaction. It takes a request from the pool, sets `request.stream = true` and yields the rows as they arrive; the request is paused while `batchSize` rows wait. Leaving the loop early cancels the request. It always reads on a pooled connection of its own, never on the ambient transaction, and it is not retried. An error rejects the loop with what `mapMsSqlError()` builds.

### Errors

`mapMsSqlError(err, driver, query, bindings)` reads the SQL Server error number from `err.number`, or from `err.originalError.info.number` when the wrapper has none:

| Error number | Thrown | Fields filled from the message |
| --- | --- | --- |
| `2627` (primary key or unique constraint), `2601` (unique index) | `UniqueViolation` | `table` (eg. `dbo.users`), `constraint` (the constraint or index name) |
| `515` (NULL into a `NOT NULL` column) | `ConstraintViolation`, `kind: 'not_null'` | `table`, `columns: [<column>]` |
| `547` (constraint conflict) | `ConstraintViolation`, `kind: 'check'`, `'foreign_key'` or `'other'` | `table`, `constraint` |
| `220`, `232`, `241`, `242`, `244`, `245`, `248`, `2628`, `8114`, `8115`, `8152` (a value the column type cannot take: overflow, failed conversion, truncated text) | `DataException` | |
| any other | `OrmException('Error executing orm command ', ...)` | `driver`, `query`, `bindings` |

The `mssql` error is `inner` on every mapped error. `UniqueViolation` extends `ResourceDuplicated` from `@spinajs/exceptions`, so an HTTP layer that maps that class answers it as a conflict. `UniqueViolation`, `ConstraintViolation`, `DataException` and `OrmException` are exported by `@spinajs/orm` ([exceptions](../orm/03-model-api.md#exceptions)); every SQL driver throws the same classes, so catch code works on any dialect.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Statement transport | `MsSqlOrmDriver.executeOnDb(stmt, params, context)` (public) | a new `mssql` request per statement, from the pool or from the transaction | | Override in a driver subclass. Call `super.executeOnDb()` to keep the behaviour, or re-implement it with `toNamedParameters()` and `IMsSqlTransactionContext`. |
| Retry policy | `isRetryableError(err)` (public engine hook of the driver) | `isRetryableErrorCode()`: network codes such as `ECONNRESET`; none of the `mssql` codes | | Override to add `ESOCKET` / `ECONNCLOSED`, and wrap `executeOnDb()` in `this.Lifecycle.withReconnect(...)`. |
| Placeholder rewriting | `toNamedParameters(stmt, count)`, exported function | | | Call it from your own `executeOnDb()`. |
| Error mapping | `mapMsSqlError(err, driver, query, bindings)`, exported function | | | Call it from your own `executeOnDb()` to throw the same error classes. |

### `toNamedParameters(stmt, count)`

| Parameter | Type | Meaning |
| --- | --- | --- |
| `stmt` | `string` | Statement with `?` placeholders. |
| `count` | `number` | How many placeholders to rename; pass the number of bindings. |
| returns | `string` | The statement with the first `count` `?` outside literals and bracketed identifiers replaced by `@p0` ... `@p<count-1>`. |

```ts sample
import { toNamedParameters } from '@spinajs/orm-mssql';

// 'SELECT * FROM [orders] WHERE [Status] = @p0 AND [Total] > @p1'
export const sql = toNamedParameters('SELECT * FROM [orders] WHERE [Status] = ? AND [Total] > ?', 2);
```

### Statement transport: custom implementation

Override `executeOnDb()` to change how every statement on a connection is sent. Register the subclass under its own driver string and select it with `Driver`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

/** Logs statements slower than 500 ms with their SQL, for a reporting connection. */
@Injectable('orm-driver-mssql-slowlog')
@NewInstance()
export class SlowQueryLoggingMsSqlDriver extends MsSqlOrmDriver {
  public async executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    const started = Date.now();

    try {
      return await super.executeOnDb(stmt, params, context);
    } finally {
      const elapsed = Date.now() - started;
      if (elapsed > 500) {
        this.Log.warn({ elapsed, sql: stmt }, 'slow query: ${elapsed} ms');
      }
    }
  }
}
```

## Important behaviour

- **Backticks are removed from the whole statement**, including inside string literals in a `RawQuery`. Bound values are not affected, because they travel as parameters. `MsSqlLiteralQuoter` refuses to inline a value containing a backtick for the same reason; see [Query dialect](05-query-dialect.md#literal-quoting-custom-implementation).
- **`toNamedParameters()` skips a `?` inside a `'...'` or `"..."` literal or a `[...]` identifier**, with doubled quotes and `]]` read as escapes. A `?` in a comment is still counted. A `?` after the last placeholder, or in a statement with no bindings, is left alone.
- **Parameter types are inferred** by `mssql` from the JavaScript value: a `string` binds as `NVARCHAR`, a `number` as `INT`, `BIGINT` or `FLOAT`, a `boolean` as `BIT`, a `Buffer` as `VARBINARY`. A JavaScript `bigint` is not accepted: `mssql` throws a `TypeError`, so bind `value.toString()`. A `Date` or `DateTime` is converted to ISO 8601 UTC text first, so it binds as `NVARCHAR` and SQL Server converts it to the column type.
- **No retries.** A transport error fails the statement at once. See [the retry example](#retry-statements-after-a-dropped-connection).
- **`ping()` goes through `executeOnDb()`.** A driver whose pool is closed or `null` reports `false` instead of throwing.
- **Failed statements are wrapped.** See [Errors](#errors). The `mssql` `RequestError` is `inner`: read `err.inner.number`, not `err.number`.
- **The kind of a `547` error is read from the message text.** `CHECK constraint` gives `check`, `FOREIGN KEY` or `REFERENCE constraint` gives `foreign_key`. A server language other than English gives `other`, and `table` / `constraint` stay `undefined`.

## Best practices

- Pass values as bindings (`where('Name', name)`, `new RawQuery(sql, [name])`); never write them into the statement text.
- When you call `executeOnDb()` directly, write `?` placeholders and pass the bindings; the driver renames them.
- Read `this.Transactions.Ambient` in an `executeOnDb()` override, so statements inside `driver.transaction()` stay on the transaction.

## Patterns and antipatterns

```ts
// Don't: a '?' in a comment before the placeholder is renamed to @p0, and the real placeholder is left as '?'
await driver.executeOnDb('SELECT * FROM [faq] /* any lang? */ WHERE [Lang] = ?', ['en'], QueryContext.Select);

// Do: keep comments out of statements with bindings
await driver.executeOnDb('SELECT * FROM [faq] WHERE [Lang] = ?', ['en'], QueryContext.Select);
```

## Examples

### Answer a duplicate e-mail with a validation message

```ts sample
import { Connection, Model, ModelBase, Primary, UniqueViolation } from '@spinajs/orm';

@Connection('mssql')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Email: string;
}

export async function register(email: string): Promise<string> {
  try {
    await User.insert(new User({ Email: email }));
    return 'created';
  } catch (err) {
    if (err instanceof UniqueViolation && err.constraint === 'UQ_users_email') {
      return 'this e-mail is already registered';
    }
    throw err;
  }
}
```

The model insert reads its result through `MsSqlServerResponseMapper`; see [Inserts and upserts](04-inserts-and-upserts.md).

### Run a raw T-SQL report

`Connections.get()` is typed as `OrmDriver`; cast to `MsSqlOrmDriver` to reach `executeOnDb()`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

export async function revenueByMonth(year: number): Promise<Array<{ Month: number; Revenue: number }>> {
  const driver = DI.get(Orm)!.Connections.get('mssql') as MsSqlOrmDriver;

  return await driver.executeOnDb('SELECT MONTH([PaidAt]) AS Month, SUM([Total]) AS Revenue FROM [dbo].[orders] WHERE YEAR([PaidAt]) = ? GROUP BY MONTH([PaidAt]) ORDER BY Month', [year], QueryContext.Select);
}
```

### Retry statements after a dropped connection

`this.Lifecycle.withReconnect()` (the driver's `ConnectionLifecycle`) retries an operation when `isRetryableError()` returns `true`, calling `connect()` between attempts. The `mssql` package reports a dropped connection as `ESOCKET`, `ECONNCLOSED` or `ENOTOPEN`, codes the default list does not contain; `executeOnDb()` rejects with an `OrmException`, so the code is on `err.inner`.

Retry reads only. The answer of a write can be lost after the server ran it, and a second run writes twice. Never retry inside a transaction: the retried statement would run outside it.

The stock `connect()` opens a new pool without closing the previous one, so this subclass closes it once the new pool is open.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver, QueryContext } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

const LOST_CONNECTION = new Set(['ESOCKET', 'ECONNCLOSED', 'ENOTOPEN']);

@Injectable('orm-driver-mssql-resilient')
@NewInstance()
export class ResilientMsSqlDriver extends MsSqlOrmDriver {
  public async connect(): Promise<OrmDriver> {
    const previous = this._connectionPool;
    await super.connect();
    // not awaited: it waits for the statements still running on the old pool
    void previous?.close().catch(() => undefined);

    return this;
  }

  public async executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    const run = () => super.executeOnDb(stmt, params, context);

    return context === QueryContext.Select && !this.Transactions.Ambient ? this.Lifecycle.withReconnect(run) : run();
  }

  public isRetryableError(err: unknown): boolean {
    const code = (err as { inner?: { code?: string } })?.inner?.code;

    return (code !== undefined && LOST_CONNECTION.has(code)) || super.isRetryableError(err);
  }
}
```

Set `Resilience.MaxRetries`, `RetryDelay` and `MaxRetryDelay` on the connection to tune the retries; see [Observability and resilience](../orm/13-observability-and-resilience.md).

## Related

- [`SqlDriver`](../orm-sql/01-sql-driver.md): `execute()`, query logging and the `executeOnDb()` contract.
- [Transactions](03-transactions.md): where the transaction's requests come from.
- [Inserts and upserts](04-inserts-and-upserts.md): what reads the `Insert` result.
- [Extending the driver](08-extending-the-driver.md): subclassing and registration rules.
