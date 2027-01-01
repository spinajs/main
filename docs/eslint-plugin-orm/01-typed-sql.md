# The `typed-sql` rule

`@spinajs/orm/typed-sql` checks each `sql` template of `@spinajs/orm` against the models in `app.manifest.json`, and writes the row type the query returns. Rule type: `problem`, with fixes and suggestions. `configs.recommended` sets it to `error`. It needs the typescript-eslint parser and no type information.

**Why it matters.** To TypeScript a `sql` template is text. A misspelled table fails at run time, and a wrong row type (`COUNT(*)` is a string on PostgreSQL) fails later, in the code that uses the row.

## How it works

1. **Find the manifest.** The rule takes the `manifest` option, else the nearest `app.manifest.json` in the folder of the file or above it. The search ends at the first folder that holds a `package.json`.
2. **Find the templates.** It collects every template whose tag is `sql`, imported by name from `@spinajs/orm`. A renamed import (`sql as q`) counts.
3. **Match each template to its record.** The manifest records each template with its file and text. When the same text is there more than once, the nearest line is used.
4. **Analyze.** It runs the SQL analyzer of `@spinajs/compiler`, the one `spinajs doctor` uses, in the dialect of the query's connection.
5. **Report.** Each error is reported on the template. A template with no error and no type argument is reported with the row it returns.

The dialect of a query is the first of:

| Source | Value |
| --- | --- |
| The `dialect` option | One name for every template the config covers |
| `package.json#spinajs.orm.dialects` of the app | A name per connection |
| The only dialect in the manifest | Used when the installed drivers declare one |
| A generic grammar | Columns whose type depends on the driver are typed `unknown` |

A name that no installed driver declares gives the generic grammar, not the only installed dialect.

## Configuration

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `manifest` | `string` | the nearest `app.manifest.json`, up to the package folder | Path of the manifest, relative to the working directory of ESLint. Set it when the manifest is not above the linted files |
| `dialect` | `string` | see the table above | A dialect name (`postgresql`, `pglite`, `mysql`, `sqlite`, `transactsql`) or a driver token (`orm-driver-postgres`) |

```js
rules: { '@spinajs/orm/typed-sql': ['error', { manifest: 'apps/billing/dist/app.manifest.json', dialect: 'postgresql' }] }
```

An unknown option fails the config.

## Messages

| Message id | Text | Fix |
| --- | --- | --- |
| `sqlProblem` | `{{code}}: {{message}}`, for the codes below | `SQL005` only: the type argument is rewritten |
| `missingRowType` | `The query returns {{row}}; declare it as sql<{{row}}>.` | Inserts `sql<Row>` |
| `unknownRowType` | `The row this query returns cannot be inferred; declare it with sql<…>.` | None. The suggestion `suggestRecord` inserts `sql<Record<string, unknown>>` |
| `staleManifest` | `{{manifest}} does not know this query: run spinajs build. Other sql templates of this file are not checked until then.` | None |

| Code | Reported when |
| --- | --- |
| `SQL002` | The table is not the table of any model |
| `SQL003` | The column is not declared on a model with `columns: 'exhaustive'`, or its prefix is no table or alias of the query, or a subquery or CTE that does not return it |
| `SQL004` | An unqualified column exists in two tables of the query |
| `SQL005` | The declared row differs from the row the query returns |
| `SQL006` | An `INSERT` has another number of values than columns |

Each code with a failing and a fixed query: [Fix the SQL errors typed-sql reports](recipes/02-fix-what-typed-sql-reports.md).

## Exports

| Export | Meaning |
| --- | --- |
| default export | The plugin: `{ meta, rules, configs }` |
| `configs.recommended` | Registers the plugin as `@spinajs/orm` and sets `typed-sql` to `error`; it has no `files` |
| `rules` | `{ 'typed-sql': typedSql }` |
| `typedSql` | The rule module, for `RuleTester` or a plugin of your own |
| `rowTypeText(row)` | The text of a row type, `{ Id: number; Name: string \| null }`, from the row columns of `@spinajs/manifest` |
| `TypedSqlOptions`, `TypedSqlMessageIds` | Types of the options and the message ids |

## Important behaviour

- **No manifest, no check.** The rule reports nothing for a file without a manifest, or with a `manifest` option that names a missing file. Run `spinajs build` before lint in CI.
- **A manifest from another folder checks nothing either.** The manifest holds the absolute path of the app, and the rule skips a file outside it without a message. Build in the checkout you lint; do not copy the manifest from another checkout, a container or an earlier CI job.
- **A changed template makes the manifest stale.** The rule reports the first unknown template of a file once and checks nothing else in that file. Run `spinajs build` again.
- **Only errors are reported.** `spinajs doctor` gives a warning for an undeclared column on a partial model, the default. The rule types that column `unknown` and reports no error.
- **A new type argument is not compared at once.** When the manifest does not know the type argument, as after `--fix`, everything except the row is checked until the next build.
- **Some templates are skipped:** one built from dynamic SQL (`sql.raw()`), a fragment that is not a statement, and one with the `spinajs-sql-ignore` comment ([Keep a query out of the SQL check](recipes/03-keep-a-query-out-of-the-check.md)).
- **A namespace import is not checked:** `orm.sql` and a `sql` that your own module exports are ignored.
- **A statement that returns no row** needs no type argument.
- **An open editor sees a new build.** The rule reads the manifest again when the file changes.

## Examples

| Code | Result |
| --- | --- |
| `` sql<{ Id: number }>`SELECT Id FROM users` `` | Not reported |
| `` sql`INSERT INTO users (Email) VALUES (${email})` `` | Not reported: no row |
| `` sql`Id = ${id}` `` | Not reported: a fragment |
| `` sql`SELECT Id, Email FROM users` `` | Reported as `missingRowType`; `--fix` inserts `<{ Id: number; Email: string }>` |
| `` sql<{ Name: string }>`SELECT Name FROM users` ``, `Name` nullable | Reported as `SQL005`; `--fix` writes `string \| null` |
| `` sql`SELECT Id FROM usrs` `` | Reported as `SQL002: Table usrs is not the table of any model` |
| `` sql`SELECT Id + 1 FROM users` `` | Reported as `unknownRowType`: the expression has no name |

## Related

- [Check raw SQL against your models with ESLint](recipes/01-check-raw-sql-with-eslint.md): the setup from install to `--fix`.
- [Typed raw SQL](../orm/17-sql-helpers.md#typed-raw-sql): `sql<Row>` and `executeSql()`.
- [`spinajs doctor`](../compiler/doctor.md#sql001-sql011-details): all SQL checks and their severities.
