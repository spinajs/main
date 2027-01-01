# Check the SQL a query compiles to

Every builder compiles to SQL text with `?` placeholders and a list of bindings before it reaches the database. This recipe asserts on that output in a unit test that needs no database server, and shows every statement a running app sends in its log.

## When to use

- A query is built from optional filters and you want a test that pins the SQL each combination produces.
- A report is slow or returns the wrong rows and you need to see the statement the ORM sent.
- You extend a dialect (a compiler, a statement) and want to see its effect.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/di`, one dialect driver (`@spinajs/orm-mysql` in the sample; `@spinajs/orm-sqlite`, `@spinajs/orm-postgres` and `@spinajs/orm-mssql` work the same way)
- A test runner; the sample uses `mocha` and `chai`

## Steps

1. Write the query in a function that takes the connection's `OrmDriver`, so a test can hand it a driver that never connects.
2. In the test, resolve the dialect's driver class with a connection entry. No `Orm`, no `connect()`: the driver's container already holds the dialect's compilers and quoters.
3. Call `toDB()` on the builder and assert on `expression` and `bindings`.

```ts sample
import { DI } from '@spinajs/di';
import { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import { expect } from 'chai';
import { after, before, describe, it } from 'mocha';

export function overdueInvoices(driver: OrmDriver, today: string, customerId?: number) {
  const query = driver.select().from('invoices').where('Status', 'unpaid').where('DueAt', '<', today);

  if (customerId !== undefined) {
    query.where('CustomerId', customerId);
  }

  return query.orderBy('DueAt').take(100);
}

describe('overdueInvoices', () => {
  const options: IDriverOptions = { Name: 'sql-check', Driver: 'orm-driver-mysql' };
  let driver: OrmDriver;

  before(async () => {
    driver = await DI.resolve(MySqlOrmDriver, [options]);
  });

  after(() => {
    DI.clearCache();
  });

  it('filters, sorts and limits in SQL', () => {
    const { expression, bindings } = overdueInvoices(driver, '2026-12-01').toDB();

    expect(expression).to.equal('SELECT * FROM `invoices` WHERE `Status` = ? AND `DueAt` < ? ORDER BY `DueAt` ASC LIMIT ?');
    expect(bindings).to.deep.equal(['unpaid', '2026-12-01', 100]);
  });

  it('adds the customer only when one is given', () => {
    const { bindings } = overdueInvoices(driver, '2026-12-01', 42).toDB();

    expect(bindings).to.deep.equal(['unpaid', '2026-12-01', 42, 100]);
  });
});
```

4. To see what a running app sends, add a log rule for the connections' loggers. Each SQL connection logs every statement at `trace` to its own logger, `orm-driver-<Name>`.

```ts
export default {
  logger: {
    rules: [
      { name: 'orm-driver-*', level: 'trace', target: 'Console' },
      { name: '*', level: 'info', target: 'Console' },
    ],
  },
};
```

## How it works

- `toDB()` resolves the builder's compiler token (`SelectQueryCompiler` for a select) from the driver's container and calls `compile()`. The class that comes back is the one the dialect registered, so quoting and clause spelling are the dialect's. See [Query compilers](../02-query-compilers.md).
- `SqlDriver.execute()`, which runs when you `await` a builder, calls the same `toDB()`. It then writes the SQL to the connection's log with `logQuery()`, measures the statement as `orm.query` and sends it with `executeOnDb()`. See [`SqlDriver`](../01-sql-driver.md).
- The log message is the SQL only. Bindings go to the structured `bindings` field, so passwords and personal data stay out of plain console text; a JSON target shows them.
- Each executed statement also gets an OpenTelemetry `db.query` span with the sanitized SQL and a fingerprint of its shape. See [Query spans](../../orm/13-observability-and-resilience.md#query-spans).

## Variations

- **Compare dialects.** Resolve `PostgresOrmDriver` (with `Driver: 'orm-driver-postgres'`) and pass it to the same function: the identifiers come out in double quotes. `toDB()` still uses `?`; the PostgreSQL driver turns them into `$1`, `$2` when it sends the statement.
- **Model queries.** In a test that boots the ORM (see [Test against an in-memory database](../../orm-sqlite/recipes/02-test-with-an-in-memory-database.md)), call `toDB()` on a model query such as `Invoice.where('Status', 'unpaid')`. The soft-delete and archive filters the model adds are part of the output.
- **Only slow statements.** Set `db.Explain.SlowQueryMs` to log, as a warning, every builder whose statements took longer than that many milliseconds. See [Slow queries](../../orm/13-observability-and-resilience.md#slow-queries).
- **Your own log line.** Override `logQuery()` in a driver subclass, eg. to add the model name. The example is in [`SqlDriver`](../01-sql-driver.md#log-every-statement-with-the-model-it-came-from).
- **Assert on log lines.** Capture the `orm-driver-*` logger in a test, see [Capture logs in tests](../../log/recipes/07-capture-logs-in-tests.md).

## Pitfalls

- **Test against the dialect you deploy.** Each driver spells SQL its own way: quotes, `LIMIT`, set membership, `Wrapper.Date()`. A string that matches on SQLite can fail on MySQL.
- **`toDB()` does not execute.** Query middleware hooks that run at execution (`beforeQueryExecution`, `afterQueryExecution`) do not run, so a condition one of them adds is missing from the output. Hooks that run when the builder is created (`afterQueryCreation`) are included.
- **A schema builder compiles to several statements.** `toDB()` on `createTable()` or `alterTable()` returns an array; `SqlDriver.execute()` sends the entries one by one, in order.
- **The log rule needs a target that exists.** `Console` is the default target; with your own `logger.targets`, name one of them.

## See also

- [Query compilers](../02-query-compilers.md)
- [`SqlDriver`](../01-sql-driver.md)
- [Adding a new SQL dialect: test the dialect without a server](../07-adding-a-sql-dialect.md#test-the-dialect-without-a-server)
- [Logging configuration and rules](../../log/02-configuration-and-rules.md)
- [Add a WHERE condition the builder does not have](02-add-a-where-condition-the-builder-does-not-have.md)
