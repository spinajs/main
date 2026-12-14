# Keep a query out of the SQL check

Some SQL cannot be checked against the models: a query on a database view no model maps, vendor syntax, or a statement assembled from parts at runtime. This recipe shows each way to leave a query unchecked, what each one silences, and which one to pick.

## When to use

- `typed-sql` reports SQL002 for a view or a table another service owns.
- A query is built from optional conditions.
- The rule cannot infer a row and you accept an untyped one.

## What you need

- The plugin set up: [Check raw SQL against your models with ESLint](01-check-raw-sql-with-eslint.md).
- Packages: `@spinajs/orm`

## Steps

1. Pick the narrowest way. Each row silences less than the one below it.

   | Way | What `typed-sql` still checks | What `spinajs doctor` does | Use it for |
   | --- | --- | --- | --- |
   | `sql<Record<string, unknown>>` | Tables and columns; only the row type is yours | Same as lint | A row the rule cannot infer |
   | A dynamic template (interpolates a fragment or `sql.raw`) | Nothing | Lists it as unchecked (SQL010, info) | Conditions or identifiers chosen at runtime |
   | `-- spinajs-sql-ignore` in the template | Nothing | Nothing (TEN002 of the tenancy rules still runs) | A view, another service's table, syntax the parser rejects |
   | `// eslint-disable-next-line @spinajs/orm/typed-sql` | Nothing | Still reports every error | Almost never: CI fails on the doctor anyway |

2. **A row the rule cannot infer:** accept the suggestion `Declare the row as Record<string, unknown>`. The tables and columns of the query are still checked.

   ```ts sample
   import { executeSql, sql } from '@spinajs/orm';

   export async function totalsWithTax(rate: number) {
     return executeSql(sql<Record<string, unknown>>`SELECT Id, Total * ${rate} FROM invoices`);
   }
   ```

   Naming the expression (`Total * ${rate} AS Gross`) is usually better: the rule then writes the row itself.

3. **A query built at runtime:** interpolate fragments. A template that interpolates another `sql` fragment or `sql.raw` is dynamic, and neither lint nor the doctor checks it. The conditions alone (`CustomerId = ${id}`) are not whole statements, so they are not checked either.

   ```ts sample
   import { executeSql, sql, type SqlFragment } from '@spinajs/orm';

   export async function searchInvoices(filter: { customerId?: number; unpaidOnly?: boolean }) {
     const conditions: SqlFragment[] = [];
     if (filter.customerId !== undefined) conditions.push(sql`CustomerId = ${filter.customerId}`);
     if (filter.unpaidOnly) conditions.push(sql`PaidAt IS NULL`);
     return executeSql(sql<{ Id: number; Total: string }>`SELECT Id, Total FROM invoices WHERE ${sql.and(conditions)}`);
   }
   ```

   Nothing checks the row type of a dynamic template: keep its columns in sync by hand, or move the query to the query builder, which models type.

4. **SQL the analyzer must not read:** put `-- spinajs-sql-ignore` in the template. Lint and the doctor skip it; the database receives it as an ordinary SQL comment.

   ```ts sample
   import { executeSql, sql } from '@spinajs/orm';

   // invoice_totals is a database view; no model maps it.
   export async function monthlyTotals() {
     return executeSql(sql<{ Month: string; Total: string }>`-- spinajs-sql-ignore
   SELECT Month, Total FROM invoice_totals ORDER BY Month`);
   }
   ```

   Keep the marker on a line of its own: `--` comments out the rest of its line.

5. Run `npx spinajs build` and lint again. A changed template is a new query to the manifest until the build records it.

## How it works

`spinajs build` records every `sql` template of `@spinajs/orm` in `sqlQueries`, with `dynamic: true` when a fragment or `sql.raw` is interpolated. The analyzer of `@spinajs/compiler`, which both the rule and the doctor run, skips a dynamic template, a template that contains `spinajs-sql-ignore`, and one that is not a whole `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` or `WITH` statement (DDL, `VALUES`, `MERGE`, `EXPLAIN`, `SHOW` and condition fragments). See [SQL001-SQL011 details](../../compiler/doctor.md#sql001-sql011-details) and [Typed raw SQL](../../orm/17-sql-helpers.md#typed-raw-sql).

## Variations

- A tenant-scoped query: `-- spinajs-sql-ignore` does not silence the doctor's TEN002 (missing tenant predicate). That rule has its own ignore comment; see [Tenancy rule details](../../compiler/doctor.md#tenancy-rule-details).

## Pitfalls

- `sql<Record<string, unknown>>` on a query whose row the rule can infer fails after the next build with SQL005 (`Id is returned but not declared; ...`). Use it only where the rule suggests it.
- An `eslint-disable` comment on a template also hides the `run spinajs build` report for a stale manifest, and that report is the one that says the rest of the file is not checked.
- Writing `unknown` or `any` for every column of a row type turns off the SQL005 check for those columns without saying so.

## See also

- [Check raw SQL against your models with ESLint](01-check-raw-sql-with-eslint.md)
- [Fix the SQL errors typed-sql reports](02-fix-what-typed-sql-reports.md)
- [SQL helpers: fragments, `sql.and`, `sql.raw`](../../orm/17-sql-helpers.md)
- [`spinajs doctor`](../../compiler/doctor.md)
