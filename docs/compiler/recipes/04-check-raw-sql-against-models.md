# Check raw SQL against your models

Hand-written SQL is where a renamed column or a typo survives until the query runs. Write raw statements with the `sql` tag of `@spinajs/orm`, and `spinajs doctor` parses each one in your database's dialect and checks its tables, columns and declared row type against your models.

## When to use

- A report, a bulk update or a tuned query is easier in SQL than in the query builder.
- You rename a column and want every raw statement that still uses the old name reported.
- You type raw rows with `sql<Row>` and want the type checked against what the query returns.

## What you need

- Packages: `@spinajs/orm` and a driver (`@spinajs/orm-sqlite` here), `@spinajs/cli` and `@spinajs/compiler` as dev dependencies
- Models for the tables the SQL reads: see [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)

## Steps

1. Name the dialect of each connection in the app's `package.json`. The value is a dialect name (`postgresql`, `pglite`, `mysql`, `sqlite`, `transactsql`) or a driver token (`orm-driver-postgres`). The keys are connection names as the templates use them.

```json
{
  "name": "billing-api",
  "spinajs": { "orm": { "dialects": { "default": "sqlite" } } }
}
```

2. Write the statements with `sql` and run them with `executeSql`. Interpolated values become bound parameters. `sql<Row>` declares the row the statement returns. Mark a model `columns: 'exhaustive'` when it declares every column of its table: an unknown column is then an error, not a warning.

```ts sample
import { Connection, Model, ModelBase, Primary, executeSql, sql } from '@spinajs/orm';

@Connection('default')
@Model('invoices', { columns: 'exhaustive' })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Total: number;

  public Status: string;
}

export interface OverdueRow {
  Id: number;
  CustomerId: number;
  Total: number;
}

export async function overdueOf(customerId: number): Promise<OverdueRow[]> {
  return await executeSql(sql<OverdueRow>`SELECT Id, CustomerId, Total FROM invoices WHERE Status = ${'overdue'} AND CustomerId = ${customerId}`);
}

export async function writeOff(ids: number[]): Promise<void> {
  // an array becomes ?, ?, ... with one binding per id
  await executeSql(sql`UPDATE invoices SET Status = ${'written-off'} WHERE Id IN (${ids})`);
}
```

3. Build and run the doctor. `spinajs build` records every `sql` template in the manifest (`sqlQueries`); `spinajs doctor` checks them.

```bash
npx spinajs build
npx spinajs doctor
```

   Had the code above been written with a wrong table name, a typo in a column and a row type with one member too many, the doctor would report:

```text
error   SQL002   src/billing/invoices.ts:24:40  Table invoice is not the table of any model
error   SQL003   src/billing/invoices.ts:28:40  Column Totl is not declared on invoices
error   SQL005   src/billing/invoices.ts:32:40  sql<…> row differs from the query: Status is declared but not returned
```

4. Fix each statement, rebuild, and run the doctor again until the SQL findings are gone.

## How it works

The compiler records each tagged template whose `sql` tag resolves to `@spinajs/orm`: its text with one `?` per interpolation, the row declared as `sql<R>`, list interpolations and the `executeSql(…, { connection })` connection. The doctor parses the text with `node-sql-parser` in the connection's dialect and resolves its tables against the models of that connection (against every model when none is on it). Raw rows are typed from each column's family and the driver's profile, then from the model property, and compared with the declared row. Only DML is checked: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` and `WITH`. Details and limits: [SQL001-SQL011 details](../doctor.md#sql001-sql011-details).

| Code | Severity | Reported |
| --- | --- | --- |
| `SQL001` | error | the statement does not parse in the connection's dialect |
| `SQL002` | error | a table no model maps |
| `SQL003` | error on an exhaustive model, else warning | a column no model declares |
| `SQL004` | error | an unqualified column that two tables of the query have |
| `SQL005` | error | the declared `sql<R>` row differs from the returned row |
| `SQL006` | error | an `INSERT` whose `VALUES` row and column list differ in length |
| `SQL010` | info | a dynamic statement, which is not checked |
| `SQL011` | warning | a connection with templates and no dialect |

## Variations

- **Another connection.** Pass it to `executeSql(fragment, { connection: 'reports' })` and add `"reports": "postgresql"` to `spinajs.orm.dialects`. Without an entry the doctor takes the dialect of the connection's driver with `--config`, else the only dialect installed.
- **A statement the checker cannot handle.** Put `-- spinajs-sql-ignore` anywhere in the template to skip it.
- **Tenant tables and cached models.** With `@spinajs/tenancy-orm`, `TEN002` reports a statement on a tenant table without a tenant predicate. With `@spinajs/cache-orm`, `CACHE003` reports a raw write to a cacheable model's table. Both read the same templates; see [spinajs doctor](../doctor.md#rules).

## Pitfalls

- **Dynamic SQL is not checked.** A template that interpolates another fragment or `sql.raw(...)` gets `SQL010` and nothing more. Keep checked statements whole; build conditions with bound values (`${value}`) instead of spliced fragments where you can.
- **Driver-typed columns.** The dialect decides how raw values arrive: PostgreSQL returns `COUNT`, `bigint` and `numeric` as strings, MySQL returns booleans and comparisons as `0`/`1`, SQLite returns dates as text. Declare the row with the type the driver returns, or `SQL005` reports the difference.
- **A partial model gives warnings only.** Models are partial by default, so an unknown column on them is a warning (the column may exist unmanaged). Mark a model `columns: 'exhaustive'` once it lists every column.
- **Names compare case-insensitively.** `invoices` and `Invoices` are one table to the checker, whatever your database does with identifier case.

## See also

- [SQL001-SQL011 details](../doctor.md#sql001-sql011-details)
- [SQL helpers](../../orm/17-sql-helpers.md)
- [Models](../../orm/02-models.md)
- [Find and fix wiring mistakes with spinajs doctor](01-fix-doctor-findings.md)
