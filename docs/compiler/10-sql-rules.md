# SQL rules

`spinajs build` records every `sql` template of `@spinajs/orm` in the manifest (`sqlQueries`). `spinajs doctor` parses each one in the dialect of its connection and checks it against the models of the app.

The codes are [SQL001](diagnostics/SQL001.md) to [SQL006](diagnostics/SQL006.md), [SQL010](diagnostics/SQL010.md) and [SQL011](diagnostics/SQL011.md).

## The dialect of a connection

The dialect decides the grammar and the types of raw rows. PostgreSQL returns `COUNT`, `bigint` and `numeric` as strings, MySQL returns booleans and comparisons as `0`/`1`, SQLite returns dates as text.

Doctor takes the first of these:

1. The dialect the app's `package.json` names for the connection:

   ```json
   { "spinajs": { "orm": { "dialects": { "default": "postgresql", "reports": "mysql" } } } }
   ```

   A value is a dialect name (`postgresql`, `pglite`, `mysql`, `sqlite`, `transactsql`) or a driver token (`orm-driver-postgres`).
2. With `--config`, the dialect of the connection's driver: `db.Connections[].Driver`, through `db.Aliases` and `db.DefaultConnection`.
3. The only dialect installed.

A named dialect that no installed driver declares never falls back to another one. Without a dialect the connection gets [SQL011](diagnostics/SQL011.md) once, and its templates are checked with a generic MySQL grammar.

Each ORM driver declares its dialect with `@SqlDialect`, and `spinajs build` records it in the manifest. A driver of your own declares one too, see [Adding a SQL dialect](../orm-sql/07-adding-a-sql-dialect.md).

## What is checked

Only `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` and `WITH` statements. A template that is not a whole statement (`` sql`a = ${x}` ``, built to be spliced in) and a DDL, `VALUES`, `MERGE`, `EXPLAIN` or `SHOW` template are recorded, but neither checked nor listed. A template that interpolates a fragment or `sql.raw()` is listed by [SQL010](diagnostics/SQL010.md) and not checked.

Tables are resolved against the models of the connection that `executeSql(…, { connection })` names. When no model is on it, or the template names no connection, every model of the app counts. Models mapped to one table contribute the union of their columns.

`-- spinajs-sql-ignore` anywhere in a template skips it.

## Known limits

- Names compare without case, whatever the database does.
- Raw rows are typed from the column's family and the driver's profile, then from model properties of type `number`, `string`, `boolean`, `bigint`, `Date` or a union of string literals. Anything else is `unknown`, a named alias such as `type Status = 'a' | 'b'` included. A `text` column whose property is a list, as `@Set()` stores one, is the stored `string`.
- A profile describes the driver's default options. An app that changes them (`decimalNumbers` of MySQL) gets other types than the rules expect.
- `SUM` and `AVG` over a column of a CTE or a sub-query are `unknown`.
- When two installed drivers declare one dialect name, the one built last wins.
- For PostgreSQL and T-SQL the `?` of a binding is rewritten before parsing. Strings, `$$…$$`, quoted names, comments and the jsonb operators `?|` and `?&` are left alone; a tagged `$tag$…$tag$` string is not.
- The PostgreSQL grammar does not parse `DELETE … USING`.

## Related

- [Check raw SQL against your models](recipes/04-check-raw-sql-against-models.md)
- [SQL analysis](07-sql-analysis.md): the same checks as functions.
- [SQL helpers](../orm/17-sql-helpers.md): `sql` and `executeSql`.
