# Fix the SQL errors typed-sql reports

`typed-sql` reports the SQL mistakes that would otherwise surface as a database error or a wrongly typed row: an unknown table, an undeclared column, an ambiguous column, a row type that lies, an `INSERT` with too few values. This recipe shows each one with the code that fails lint and the fix.

## When to use

- ESLint shows `SQL00x: ...` on a `sql` template and you want to know what it means.
- You want misspelled columns to be errors, not `unknown` fields.
- You are deciding whether to trust a row type someone wrote by hand.

## What you need

- The plugin set up and `spinajs build` run: [Check raw SQL against your models with ESLint](01-check-raw-sql-with-eslint.md).
- The examples run on PostgreSQL (`"default": "postgresql"` in `package.json#spinajs.orm.dialects`) against these two models:

```ts sample
import { Column, Connection, Model, ModelBase, Primary } from '@spinajs/orm';

// Declares every column of its table: an unknown column is an error.
@Connection('default')
@Model('invoices', { columns: 'exhaustive' })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  @Column({ family: 'decimal', precision: 12, scale: 2 })
  public Total: number;

  public PaidAt: Date | null;
}

// Partial (the default): the table may have columns the model does not declare.
@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Email: string;
}
```

## Steps

Every `// Don't` block below fails `npx eslint src` with the message in its comment. Change the SQL as in the `// Do` block, run `spinajs build` again (the edited text is a new query to the manifest), then lint.

1. **SQL002: a table no model maps.** The rule knows only the tables of the models in the app manifest.

   ```ts
   // Don't: fails lint with "SQL002: Table invoice is not the table of any model"
   const ids = sql`SELECT Id FROM invoice`;
   ```

   ```ts
   // Do: the table of @Model('invoices')
   const ids = sql<{ Id: number }>`SELECT Id FROM invoices`;
   ```

   For a table that no model maps on purpose (a view, a table of another service), use the ignore marker; see [Keep a query out of the SQL check](03-keep-a-query-out-of-the-check.md).

2. **SQL003: a column the model does not declare.** On an `exhaustive` model this is an error.

   ```ts
   // Don't: fails lint with "SQL003: Column Totl is not declared on invoices"
   const totals = sql`SELECT Id, Totl FROM invoices`;
   ```

   ```ts
   // Do
   const totals = sql<{ Id: number; Total: string }>`SELECT Id, Total FROM invoices`;
   ```

   On a partial model the same typo passes lint: the column may exist without a model field, so `--fix` types it `unknown` (`sql<{ Id: number; Nmae: unknown }>`) and only `spinajs doctor` warns. To turn such typos into errors, declare every column and mark the model `@Model('customers', { columns: 'exhaustive' })`; see [Column SQL specs, indexes and partial models](../../orm/02-models.md#column-sql-specs-indexes-and-partial-models).

3. **SQL004: an unqualified column two tables have.** The database rejects it as ambiguous.

   ```ts
   // Don't: fails lint with "SQL004: Column Id is ambiguous: invoices, customers have it"
   const rows = sql`SELECT Id, Name FROM invoices JOIN customers ON customers.Id = invoices.CustomerId`;
   ```

   ```ts
   // Do: qualify it
   const rows = sql<{ Id: number; Name: string | null }>`SELECT invoices.Id, Name FROM invoices JOIN customers ON customers.Id = invoices.CustomerId`;
   ```

4. **SQL005: a row type that differs from the query.** The rule compares the names, types and nullability of `sql<Row>` with the row the query returns in the connection's dialect. `--fix` rewrites the type argument.

   ```ts
   // Don't: fails lint with "SQL005: sql<…> row differs from the query: Total is string, declared number"
   const totals = sql<{ Id: number; Total: number }>`SELECT Id, Total FROM invoices`;
   ```

   ```ts
   // Do: PostgreSQL returns decimal as text; parse it where you use it
   const totals = sql<{ Id: number; Total: string }>`SELECT Id, Total FROM invoices`;
   ```

   The same check catches a nullable column declared non-null (`PaidAt can be null, declared Date`), a returned column missing from the type and a declared column the query does not return.

5. **SQL006: an `INSERT` with a different number of values and columns.**

   ```ts
   // Don't: fails lint with "SQL006: INSERT column list and VALUES row 1 differ in length"
   const insert = sql`INSERT INTO invoices (CustomerId, Total) VALUES (${customerId})`;
   ```

   ```ts
   // Do
   const insert = sql`INSERT INTO invoices (CustomerId, Total) VALUES (${customerId}, ${total})`;
   ```

   An array bound to one placeholder expands to several values, so a template that binds an array is not checked for SQL006.

6. **A row the rule cannot infer.** An expression without an alias is named differently by each database, so the rule cannot write a row for it and offers a suggestion (not a fix): `sql<Record<string, unknown>>`.

   ```ts
   // Don't: fails lint with "The row this query returns cannot be inferred; declare it with sql<…>."
   const doubled = sql`SELECT Total * 2 FROM invoices`;
   ```

   ```ts
   // Do: name the column; --fix writes the row and types what it cannot tell as unknown
   const doubled = sql<{ Doubled: unknown }>`SELECT Total * 2 AS Doubled FROM invoices`;
   ```

## How it works

The rule runs the SQL analyzer `spinajs doctor` uses and reports only its **errors** for SQL002 to SQL006. Doctor warnings, such as SQL003 on a partial model, never fail lint. The doctor codes, severities and dialect rules are listed in [`spinajs doctor`](../../compiler/doctor.md#sql001-sql011-details).

Raw SQL skips the model's value converters, so a column is typed by what the driver returns: the dialect's type for the column's family (`decimal` is `string` on PostgreSQL), else the model field's type when it is `number`, `string`, `boolean`, `bigint`, `Date` or a string literal union, else `unknown`. `COUNT(*)` is a `string` on PostgreSQL and a `number` on MySQL.

## Pitfalls

- A template that does not parse in its dialect is reported as "The row this query returns cannot be inferred", not as a syntax error: SQL001 is a doctor error only. When a plain `SELECT` gets that message, run `npx spinajs doctor` to see the parse error.
- Do not silence SQL005 by writing `unknown` or `any` for every column: those match any type, so the check no longer protects the field.
- The row type `--fix` writes is newer than the manifest. Until the next `spinajs build`, the rule checks that template for everything except its row.

## See also

- [Check raw SQL against your models with ESLint](01-check-raw-sql-with-eslint.md)
- [Keep a query out of the SQL check](03-keep-a-query-out-of-the-check.md)
- [Models: partial and exhaustive](../../orm/02-models.md#column-sql-specs-indexes-and-partial-models)
- [`spinajs doctor`](../../compiler/doctor.md)
