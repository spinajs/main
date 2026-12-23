# SQL analysis

`@spinajs/compiler/sql` holds the functions that check one `sql` template against the models of a manifest. The [SQL rules](10-sql-rules.md) of the doctor and the lint rules of `@spinajs/eslint-plugin-orm` use them. Use them for an editor extension, a lint rule or a script of your own.

```ts sample
import { analyzeSql, GENERIC_SQL_DIALECT, resolveSqlDialect } from '@spinajs/compiler/sql';
import { readManifest } from '@spinajs/manifest';

export async function tablesOfEachQuery(path: string): Promise<void> {
  const manifest = await readManifest(path);
  const profile = resolveSqlDialect(manifest) ?? GENERIC_SQL_DIALECT;
  for (const query of manifest.sqlQueries ?? []) {
    const { tables, problems } = analyzeSql(query, manifest, profile);
    process.stdout.write(`${query.source.file}:${query.source.line} ${tables.join(', ')} (${problems.length} problem(s))\n`);
  }
}
```

## How it works

1. `resolveSqlDialect` picks the dialect profile of a connection from those the installed drivers declare.
2. `parseSql` rewrites the `?` of the template to the driver's placeholders and parses the text with that dialect's grammar.
3. `analyzeSql` resolves tables and columns against the models and infers the row a `SELECT` or a `RETURNING` gives.

## Analyse a query

`analyzeSql(query, manifest, profile)` returns a `SqlAnalysis`:

| Member | Meaning |
| --- | --- |
| `tables` | Names of the model tables the statement uses |
| `columns` | `{ table, column }` for each column that was resolved |
| `row` | `{ name, ts, nullable }` for each column of the result, or `'unknown'` |
| `problems` | Diagnostics [SQL001](diagnostics/SQL001.md) to [SQL006](diagnostics/SQL006.md), at the source of the template |

A dynamic template, a template that is no whole statement and one with `-- spinajs-sql-ignore` give an empty result with `row: 'unknown'`.

## Functions

| Function | Purpose |
| --- | --- |
| `isSqlStatement(text)` | Whether the text is a whole `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` or `WITH` statement, not a fragment |
| `renderSqlTemplate(strings)` | The text of a template from its literal parts: one `?` per interpolation |
| `parseSql(text, profile)` | A `ParseResult`: `{ ok: true, statements }`, or `{ ok: false, message, valuesRow? }`. `valuesRow` is the 1-based `VALUES` row whose length differs from the column list. A statement is a `SqlNode`, whose shape depends on the grammar |
| `bindParameters(text, style)` | The text with the placeholders the driver sends: `question` keeps `?`, `dollar` gives `$1`, `at-p0` gives `@p0`. Strings, quoted names and comments are left alone |
| `SQL_IGNORE_MARKER` | `'spinajs-sql-ignore'` |

## Dialects

A `SqlDialectProfile` names a grammar, a placeholder style and the TypeScript type each column family has in a raw row. ORM drivers declare it with `@SqlDialect`, and the build records it as `sqlDialects`; see [Adding a SQL dialect](../orm-sql/07-adding-a-sql-dialect.md).

| Function | Purpose |
| --- | --- |
| `resolveSqlDialect(manifest, declared?, driver?)` | The profile named by `declared`, else by `driver`, else the only one installed. A name that is not installed gives `undefined`, never another dialect |
| `findSqlDialect(manifest, nameOrDriver)` | The profile with this name or driver token. When two match, the last fragment wins |
| `readSqlDialects(appRoot)` | `spinajs.orm.dialects` of the app's `package.json`: connection to dialect |
| `GENERIC_SQL_DIALECT` | A MySQL grammar in which every type that depends on the driver is `unknown`. Use it when no dialect is known |

## Related

- [SQL rules](10-sql-rules.md): what is checked and the known limits
- [Check raw SQL against your models](recipes/04-check-raw-sql-against-models.md)
