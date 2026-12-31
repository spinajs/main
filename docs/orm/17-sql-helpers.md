# SQL helpers

Small functions for stores that talk to a connection directly (`driver.select()`, `driver.insert()`, …) instead of through models. They cover what every such store repeats: counting affected rows and building SQL with bindings. For composite keys, many rows and counters the query builder is enough; the sections below show how.

All of them are exported from `@spinajs/orm`. None of them asks which database it runs on. What differs between databases is the driver's job: duplicate keys reject with `UniqueViolation` (a `ResourceDuplicated`), statement limits come from the driver, and SQL that each dialect spells its own way comes from the connection's `SqlExpressions`.

| Helper | What it does |
| --- | --- |
| `rowsAffected(result)` | `RowsAffected` of a write result; `0` when the driver reports no number |
| `sql` | Tagged template that builds a `SqlFragment` (`{ sql, bindings }`), plus `sql.raw`, `sql.join`, `sql.and`, `sql.or`, `sql.TRUE`, `sql.FALSE` |
| `isSqlFragment(value)` | Type guard for a `SqlFragment` |
| `executeSql(fragment, { connection? })` | Runs a `SqlFragment` and returns its rows; see [Typed raw SQL](#typed-raw-sql) |
| `toRawQuery(fragment)` | A `RawQuery` for `where()`, `select()` and the other builder methods that take one |
| `hydratedValue(descriptor, column, row)` | The value of `column` in a raw row as the model holds it, through the column's converter |
| `toSingleLine(text)` | The text without line terminators; see [One-line text](#one-line-text) |
| `everyNthCall(n)` | A counter that is `true` on every `n`-th call, to purge old rows from a hot path now and then instead of on a timer |
| `SqlExpressions` | Per-dialect SQL for a cast to text, a datetime as text, a substring test, a byte-exact comparison and a readable-datetime test; resolved from the connection |

## How it works

### Affected rows

`rowsAffected()` returns `0` when the result has no numeric `RowsAffected`. A conditional write such as "revoke if not yet revoked" therefore reads an unknown count as "nothing happened", never as success.

### One-line text

`toSingleLine(text)` replaces every line terminator, U+2028 and U+2029 included, with a space. Use it for a name or a message that goes into a `--` SQL comment or a source comment: a terminator would end the comment and turn the rest into code.

### Duplicate keys

A statement that breaks a unique or primary key constraint rejects with `UniqueViolation` from `@spinajs/orm`. It extends `ResourceDuplicated` (from `@spinajs/exceptions`), so catching either works. Its `inner` is the client's error; `table`, `constraint` and `columns` carry what the server reported, where it reports them. A `NOT NULL`, `CHECK` or foreign-key failure rejects with `ConstraintViolation`, an `OrmException` whose `kind` is `not_null`, `check`, `foreign_key` or `other`. Each driver maps its own server's signal:

| Driver | `UniqueViolation` | `ConstraintViolation` |
| --- | --- | --- |
| PostgreSQL | `code === '23505'` | the rest of SQLSTATE class `23` |
| MySQL | `errno === 1062` | `errno` `1048`, `1364`, `1451`, `1452`, `3819` |
| MSSQL | `number === 2627` (key or constraint) or `2601` (unique index) | `number` `515`, `547` |
| SQLite | `SQLITE_CONSTRAINT` with `UNIQUE constraint failed` or `PRIMARY KEY must be unique` | any other `SQLITE_CONSTRAINT`, told apart by its message |

Every other error rejects as `OrmException` with the client's error as `inner`.

### Dialect expressions

`driver.Container.resolve(SqlExpressions)` returns the connection's `SqlExpressions`. Each driver registers its own in `resolve()`. A string argument is SQL without bindings, such as a quoted column; a `SqlFragment` argument carries its bindings into the result.

| Method | Returns | SQLite | PostgreSQL | MySQL | MSSQL |
| --- | --- | --- | --- | --- | --- |
| `castText(expression, length?)` | `expression` as text; `length` bounds the type where the dialect needs one | `CAST(x AS TEXT)` | `CAST(x AS TEXT)` | `CAST(x AS CHAR[(n)])` | `CAST(x AS NVARCHAR(n \| MAX))` |
| `datetimeText(expression)` | A datetime column as text, never shifted into the process zone. The text differs by dialect: SQLite returns the stored ISO 8601 text (`yyyy-MM-ddTHH:mm:ss.SSSZ`), PostgreSQL a `timestamptz` in the UTC session (`yyyy-MM-dd HH:mm:ss[.SSS]+00`), MySQL and MSSQL `yyyy-MM-dd HH:mm:ss.SSS` | `x` (stored as text) | `CAST(x AS TEXT)` | `CAST(x AS CHAR)` | `CONVERT(varchar(23), x, 121)` |
| `contains(haystack, needle)` | `SqlFragment`, true where `needle` occurs in `haystack` | `instr(h, n) > 0` | `strpos(h, n) > 0` | `LOCATE(n, h) > 0` | `CHARINDEX(n, h) > 0` |
| `equalsExactly(left, right)` | `SqlFragment`, `left = right` byte for byte, whatever the column collation | `l = r COLLATE BINARY` | `l = r` | `CAST(l AS BINARY) = CAST(r AS BINARY)`, which still holds beside a plain `l = r` (MySQL folds a bare `l` to that constant) | `l = r COLLATE Latin1_General_BIN2` plus a `LEN(… + 'x')` check for trailing spaces; binds `right` twice |
| `concat(...parts)` | The parts joined as text; each part is SQL without bindings or a `?` placeholder | `a \|\| b` | `a \|\| b` | `CONCAT(a, b)` | `CONCAT(a, b)` |
| `rowLock(mode)` | The clause after a `SELECT` that locks the rows it reads; `mode` is `'update'` or `'share'`. `forUpdate()` and `forShare()` of the [query builder](05-query-builder.md) use it | empty: no row locks | `FOR UPDATE`, `FOR SHARE` | `FOR UPDATE`, `LOCK IN SHARE MODE` | empty: the lock is a table hint, which the select compiler writes |
| `readableDatetime(expression)` | True where the datetime column holds a value the driver's converter reads as a valid date; false for NULL | `julianday(x) IS NOT NULL` and checks for the text the converter does not parse | `x IS NOT NULL AND isfinite(x) AND x <= '275760-09-13T00:00:00Z'` | `x IS NOT NULL AND DAYOFMONTH(x) <> 0 AND MONTH(x) <> 0` | `x IS NOT NULL` (its datetime types hold no unreadable value) |

`equalsExactly` alone does not seek an index on `left`: the MySQL cast and the MSSQL `COLLATE` hide the column from it. Beside an indexed column, keep the plain `where(column, value)` too: the plain equality seeks, `equalsExactly` decides. On a builder, [`whereExactly(column, value)`](28-filtering.md#conditions) emits both, and [`whereReadableDatetime(column)`](28-filtering.md#conditions) emits `readableDatetime` with the column quoted and qualified.

PGlite follows the PostgreSQL column. The base `SqlExpressions` throws `NotSupported` from every method, so a driver that registers none fails loudly instead of emitting another dialect's SQL. To add or fix one, subclass a shipped implementation and register it `.as(SqlExpressions)` in the driver's `resolve()`; see [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md).

Every shipped driver reads datetime columns as UTC instants, so a model column or a plain select needs no `datetimeText()`. Because its text differs by dialect, do not compare or parse it across connections. Use `equalsExactly()` where a match must not fold case, such as a secret or a token, on a column declared without [`exact()`](09-schema-builder.md#exact-columns).

### SQL fragments

In `` sql`…` `` a nested fragment is inlined with its bindings, an array becomes `?, ?, …`, and any other value becomes one `?`. An empty array throws `InvalidArgument`, because `IN ()` is not valid SQL. Identifiers are never quoted: pass them through `sql.raw()` or quote them with the driver's `IdentifierQuoter`.

`sql.and()` and `sql.or()` wrap each part in parentheses. One part is returned as is. No parts gives `sql.TRUE` (`1 = 1`) for `and` and `sql.FALSE` (`1 = 0`) for `or`. Neither uses boolean literals, which MSSQL lacks. `sql.join(parts, separator)` joins fragments and their bindings with any other separator, such as `', '`.

### Composite keys

Row-value `(a, b) IN ((?, ?), …)` is not portable. Give [`whereAny()`](28-filtering.md#conditions) one callback per group with `where(a, …).whereIn(b, […])`; the groups are joined with `OR`. A group whose list is empty matches nothing, and so does a `whereAny()` without arguments. `edgesOf()` below does it.

### Batches

Each driver declares its server's limits as `MaxBindings` (parameters per statement) and `MaxInsertRows` (rows per `VALUES` list); a driver that declares none has no limit.

- **Insert.** `driver.insert().into(table).values(rows)` splits `rows` into as many statements as the limits need. Several statements run in one transaction, and `RowsAffected` is their sum. An empty array throws `InvalidArgument`: check for it first.
- **Delete.** `whereIn()` does not split its values. Loop over `chunk(values, 1000)` of `@spinajs/util`; every shipped driver binds at least 2000 values.
- **Purge.** Select a limited number of keys, then delete them with the condition repeated, so that a row that changed in between stays. `purgeExpired()` below does it.

### Version rows

A counter in a row takes two statements: an insert of `0` with `orIgnore()`, then an update with [`increment()`](29-insert-update-and-delete.md). The increment is a single statement, so concurrent calls never lose a count. Run both inside the caller's transaction when the new version must commit with the change it counts.

## Usage

```ts sample
import { ResourceDuplicated } from '@spinajs/exceptions';
import { IdentifierQuoter, IWhereBuilder, OrmDriver, SqlExpressions, everyNthCall, rowsAffected, sql, toRawQuery } from '@spinajs/orm';
import { chunk } from '@spinajs/util';

const purgeNow = everyNthCall(64);

async function purgeExpired(driver: OrmDriver, now: Date): Promise<number> {
  const expired = function (this: IWhereBuilder<unknown>) {
    this.where('expires_at', '<=', now);
  };
  const rows = await driver.select().from('nonce').select('k').where(expired).orderBy('k').take(500).asRaw<{ k: string }[]>();
  if (rows.length === 0) return 0;
  return rowsAffected(await driver.del().from('nonce').whereIn('k', rows.map((r) => r.k)).where(expired));
}

export async function claim(driver: OrmDriver, key: string, expiresAt: Date, now: Date): Promise<boolean> {
  if (purgeNow()) {
    await purgeExpired(driver, now);
  }
  try {
    await driver.insert().into('nonce').values({ k: key, expires_at: expiresAt });
    return true;
  } catch (err) {
    if (!(err instanceof ResourceDuplicated)) throw err;
  }
  // Take over an expired claim; an unknown row count is not a win.
  return rowsAffected(await driver.update().in('nonce').update({ expires_at: expiresAt }).where('k', key).where('expires_at', '<=', now)) === 1;
}

interface Edge {
  parent_type: string;
  parent_id: string;
  child_id: string;
}

export async function copyEdges(driver: OrmDriver, edges: Edge[]): Promise<number> {
  return edges.length === 0 ? 0 : rowsAffected(await driver.insert().into('edge').values(edges));
}

export async function removeChildren(driver: OrmDriver, ids: string[]): Promise<void> {
  for (const part of chunk(ids, 1000)) {
    await driver.del().from('edge').whereIn('child_id', part);
  }
}

export async function edgesOf(driver: OrmDriver, parents: Map<string, string[]>): Promise<Edge[]> {
  const groups = [...parents].map(
    ([type, ids]) =>
      function (this: IWhereBuilder<Edge>) {
        this.where('parent_type', type).whereIn('parent_id', ids);
      },
  );
  return driver.select<Edge[]>().from('edge').whereAny(...groups);
}

export async function bumpVersion(driver: OrmDriver, domain: string): Promise<void> {
  await driver.insert().into('version').values({ domain, version: 0 }).orIgnore();
  await driver.update().in('version').increment('version').where({ domain });
}

export async function visible(driver: OrmDriver, owner: string, teams: string[]): Promise<{ id: number }[]> {
  const where = sql.or([sql`owner_id = ${owner}`, ...(teams.length ? [sql`team_id IN (${teams})`] : [])]);
  return driver.select<{ id: number }[]>().from('document').where(toRawQuery(where));
}

// Confirm a pending MFA enrolment only for the exact secret it was started with; MySQL and MSSQL collations ignore case.
export async function confirmEnrolment(driver: OrmDriver, identity: string, secretEnc: string, at: Date): Promise<boolean> {
  const column = driver.Container.resolve(IdentifierQuoter).quote('secret_enc');
  const same = driver.Container.resolve(SqlExpressions).equalsExactly(column, sql`${secretEnc}`);
  return rowsAffected(await driver.update().in('mfa').update({ confirmed_at: at }).where('identity', identity).whereNull('confirmed_at').where(toRawQuery(same))) === 1;
}
```

## Typed raw SQL

`sql<Row>` declares the row a statement returns, and `executeSql` runs a fragment and returns the rows:

```ts
import { executeSql, sql } from '@spinajs/orm';

const rows = await executeSql(sql<{ Id: number; Email: string }>`SELECT Id, Email FROM users WHERE Id = ${id}`);
// rows: { Id: number; Email: string }[]
await executeSql(sql`DELETE FROM sessions WHERE ExpiresAt < ${now}`, { connection: 'sessions' });
```

The rows are what the driver returns: no model, no hydration, no value converters. Without `connection` the fragment
runs on `'default'`; a connection that does not exist throws `InvalidOperation`. The query middlewares run, and the
statement joins the transaction in scope. It always runs on the primary, and it marks a
[read-your-writes scope](24-read-replicas.md#read-your-writes) even when it only reads. `spinajs build` records every
`sql` template in the manifest (`sqlQueries`) so `spinajs doctor` can check it against the models. A template that
interpolates another fragment or `sql.raw` is dynamic and is not checked. Put `-- spinajs-sql-ignore` in a template to
skip it. The [`typed-sql`](../eslint-plugin-orm/01-typed-sql.md) rule of `@spinajs/eslint-plugin-orm` makes the same check in ESLint.

## Related

- [Query builder](05-query-builder.md): the methods that take a `RawQuery`.
- [Transactions](08-transactions.md): run several of these writes together.
- [Typed queries](18-typed-queries.md): column and value checks for the query builder.
