# Check raw SQL against your models with ESLint

A `sql` template of `@spinajs/orm` is a plain string to TypeScript: a misspelled table fails at runtime, and `executeSql` returns rows typed `unknown`. The `typed-sql` rule checks each template against the models `spinajs build` recorded in `app.manifest.json`, and `--fix` writes the row type the query returns.

## When to use

- You write raw SQL (`sql` + `executeSql`) for reports, aggregates or bulk updates, next to your models.
- A wrong table or column name should fail lint in the editor, not a request in production.
- You want `executeSql` results typed by what the database driver really returns, without writing the row type by hand.

## What you need

- Packages: `@spinajs/eslint-plugin-orm` (dev), `eslint` 9 or 10, `typescript-eslint`, `typescript`, Node 22 or later.
- Models of `@spinajs/orm`; see [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md).
- `spinajs build` (`@spinajs/cli` with `@spinajs/compiler`), which writes `app.manifest.json`; see [`build`](../../cli/08-command-reference.md#build).

## Steps

1. Install the plugin and its peers.

   ```sh
   npm i -D @spinajs/eslint-plugin-orm eslint typescript-eslint typescript
   ```

2. Add the recommended config to `eslint.config.mjs`. It registers the plugin as `@spinajs/orm` and turns on `@spinajs/orm/typed-sql` as an error. The rule needs the TypeScript parser, but no type information (no `parserOptions.project`).

   ```js
   // eslint.config.mjs
   import { defineConfig } from 'eslint/config';
   import tseslint from 'typescript-eslint';
   import orm from '@spinajs/eslint-plugin-orm';

   export default defineConfig(
     { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
     { ...orm.configs.recommended, files: ['src/**/*.ts'] },
   );
   ```

3. Name the SQL dialect of each connection in the app's `package.json`. The dialect decides the grammar and how raw values come back: PostgreSQL returns `decimal` and `COUNT(*)` as strings, MySQL returns `COUNT(*)` as a number.

   ```json
   {
     "name": "billing",
     "spinajs": { "orm": { "dialects": { "default": "postgresql", "reports": "mysql" } } }
   }
   ```

   A value is a dialect name an installed driver declares (`postgresql`, `pglite`, `mysql`, `sqlite`, `transactsql`) or a driver token (`orm-driver-postgres`).

4. Write the query without a row type.

   ```ts sample
   import { Column, Connection, Model, ModelBase, Primary, executeSql, sql } from '@spinajs/orm';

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

   export async function unpaidInvoices(customerId: number) {
     return executeSql(sql`SELECT Id, Total, PaidAt FROM invoices WHERE CustomerId = ${customerId} AND PaidAt IS NULL`);
   }
   ```

5. Record the templates, then lint with `--fix`. `spinajs build` reads `lib/config`, so compile first.

   ```sh
   npx tsc -b
   npx spinajs build
   npx eslint --fix src
   ```

   Before the fix, ESLint reports:

   ```text
   The query returns { Id: number; Total: string; PaidAt: Date | null }; declare it as sql<{ Id: number; Total: string; PaidAt: Date | null }>.
   ```

   After it, the template carries the row and `unpaidInvoices()` returns `Promise<{ Id: number; Total: string; PaidAt: Date | null }[]>`:

   ```ts
   return executeSql(sql<{ Id: number; Total: string; PaidAt: Date | null }>`SELECT Id, Total, PaidAt FROM invoices WHERE CustomerId = ${customerId} AND PaidAt IS NULL`);
   ```

   `Total` is a `string` although the model says `number`: raw SQL skips the model's converters, and the PostgreSQL driver returns `decimal` as text. The row type tells you to parse it.

## How it works

1. For each linted file the rule looks for `app.manifest.json` in the file's folder and above it, up to the folder that holds a `package.json`. A file with no manifest on that path, or outside the app root the manifest names, is not checked.
2. It collects every tagged template whose tag is `sql` imported from `@spinajs/orm` (a renamed import counts) and finds each one among the manifest's `sqlQueries` by file and text. When the file moved since the build, it takes the recorded query of the same text on the nearest line.
3. It analyzes the query with the SQL analyzer of `@spinajs/compiler`, the one `spinajs doctor` uses, in the dialect of the query's connection: the `dialect` option, else `package.json#spinajs.orm.dialects`, else the only dialect the manifest lists, else a generic grammar that types driver-dependent columns `unknown`.
4. It reports the errors SQL002 to SQL006 on the template. With no error and no type argument it reports the row and fixes it by inserting `sql<Row>`. A statement that returns no row (an `UPDATE` without `RETURNING`) needs no type argument.

The rule reads the manifest again only when the file changes, so an editor picks up a new `spinajs build` without a restart. What each error means and how to fix it: [Fix the SQL errors typed-sql reports](02-fix-what-typed-sql-reports.md). Full rule reference: [`@spinajs/eslint-plugin-orm`](../README.md#typed-sql).

## Variations

- A query on another connection: pass the template straight to `executeSql` with the connection name. `spinajs build` records that name, and the rule takes the connection's dialect, here `mysql`, where `COUNT(*)` is a number.

  ```ts sample
  import { executeSql, sql } from '@spinajs/orm';

  export async function unpaidCount(): Promise<number> {
    const [row] = await executeSql(sql<{ Unpaid: number }>`SELECT COUNT(*) AS Unpaid FROM invoices WHERE PaidAt IS NULL`, { connection: 'reports' });
    return row.Unpaid;
  }
  ```

- The manifest elsewhere: `spinajs build -o dist/app.manifest.json`, or a lint run from a monorepo root, needs the `manifest` option, relative to the ESLint working directory. `dialect` overrides `package.json` for every template the config covers.

  ```js
  // eslint.config.mjs at the monorepo root
  import { defineConfig } from 'eslint/config';
  import tseslint from 'typescript-eslint';
  import orm from '@spinajs/eslint-plugin-orm';

  export default defineConfig(
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    {
      ...orm.configs.recommended,
      files: ['apps/billing/src/**/*.ts'],
      rules: { '@spinajs/orm/typed-sql': ['error', { manifest: 'apps/billing/dist/app.manifest.json', dialect: 'postgresql' }] },
    },
  );
  ```

- CI: run `spinajs build` before `eslint`, and `spinajs doctor` beside it for the checks lint leaves out. See [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md).

## Pitfalls

- No manifest, no check. On a fresh clone or in a CI job that skips `spinajs build`, the rule finds no `app.manifest.json` and reports nothing. Run the build first.
- After you edit a template, its text is no longer in the manifest. The rule reports `app.manifest.json does not know this query: run spinajs build` once and checks no other template of that file until the next build.
- A fragment built into a variable and passed to `executeSql(q, { connection: 'reports' })` later is checked in the dialect of `default`: the build reads the connection only from a template written inside the `executeSql` call.
- Only `sql` imported from `@spinajs/orm` itself is checked. A namespace import (`orm.sql`) or a `sql` re-exported from a module of your own is not.

## See also

- [`@spinajs/eslint-plugin-orm`](../README.md)
- [Typed raw SQL](../../orm/17-sql-helpers.md#typed-raw-sql)
- [`spinajs doctor` SQL rules](../../compiler/doctor.md#sql001-sql011-details)
- [Fix the SQL errors typed-sql reports](02-fix-what-typed-sql-reports.md)
- [Keep a query out of the SQL check](03-keep-a-query-out-of-the-check.md)
