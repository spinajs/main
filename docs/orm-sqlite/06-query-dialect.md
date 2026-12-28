# Query dialect

How `SELECT`s and `WHERE` clauses come out on SQLite: `ORDER BY`, joins, set membership with `instr`, prefixes with `GLOB`, long `IN` lists through `json_each`, the database clock for `driver.clock().now()`, backtick identifiers, `LIMIT ? OFFSET ?`. Everything not listed here is the shared `@spinajs/orm-sql` spelling; see [Query compilers](../orm-sql/02-query-compilers.md) and [Statements](../orm-sql/03-statements.md).

## How it works

1. A select builder compiles with the shared `SqlSelectQueryCompiler`. For each clause it resolves a token from the driver container.
2. **`ORDER BY`**: `OrderByQueryCompiler` is `SqliteOrderByCompiler`. It reads `getSorts()` and renders every sort entry, in call order, as `` [`alias`.]`column` ASC|DESC ``, joined with `, `. Names are quoted with the `IdentifierQuoter`.
3. **Joins**: `JoinStatement` is `SqlLiteJoinStatement`, which builds like `SqlJoinStatement` with one difference, in `nestUnder()`: a join inside a nested `populate()` gets the alias `` `$Order_UowClient$` `` instead of `` `$Order.UowClient$` ``, because SQLite does not resolve a dotted alias of a parenthesised join. Sorts of that relation use the same alias; raw SQL that names it must too. `RIGHT JOIN` works: the bundled SQLite is 3.44 and has it since 3.39.
4. **Set membership**: `whereInSet(col, values)` / `whereNotInSet(...)` resolve `InSetStatement`: `SqliteInSetStatement`. Each value becomes `(instr(',' || IFNULL(col, '') || ',', ?) > 0)` with the binding `,value,`; several values are joined with `OR`; `whereNotInSet` negates each and joins with `AND`. An empty value list gives `(1 = 0)`, or `(1 = 1)` when negated. A value containing `,` throws `InvalidArgument`.
5. **Prefix**: `whereStartsWith(col, prefix)` resolves `StartsWithStatement`: `SqliteStartsWithStatement`, `` `col` GLOB ? `` bound with each `*`, `?` and `[` of the prefix wrapped in brackets and `*` appended. `GLOB` is used because SQLite's `LIKE` ignores ASCII case whatever the column's collation; `GLOB` never does.
6. **Value lists**: `whereIn(col, values)` / `whereNotIn(...)` resolve `InStatement`: `SqliteInStatement`. Up to 1000 values render `` `col` IN (?,?,...) ``. More than 1000 values, all strings or finite numbers after conversion, render `` `col` IN (SELECT value FROM json_each(?)) `` with the list bound as one JSON array. An empty list gives `1 = 0`, or `1 = 1` for `whereNotIn`.
7. **Database clock**: `driver.clock()` takes its SQL from `SqliteClockQueryCompiler`; its `now()` is `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`. It returns the text the datetime converter writes, so `where('ExpiresAt', '>', driver.clock().now())` compares stored instants as text correctly.
8. **Text cast**: `Wrapper.Text(col)` resolves `TextWrapper`, the shared `SqlTextWrapper`: `` CAST(`col` AS TEXT) ``, qualified by the query alias when there is one. It works in `where()`, `whereIn()` and `whereNotIn()`; a sub-query in place of the value list throws `InvalidArgument`.
9. **Limit**: `LimitQueryCompiler` is `SqliteLimitQueryCompiler`: ` LIMIT ?` for `take(n)`, ` OFFSET ?` for `skip(n)`, and ` LIMIT -1` (SQLite's "no limit") for `skip()` without `take()`.
10. **Recursive CTEs**: the select compiler's `recursive(builder)`, mixed in from the shared `SqlWithRecursiveCompiler` (`WITH RECURSIVE recursive_cte(...) AS ( ... )`).
11. **Other `WHERE` forms**: `whereColumn()` with `outer()`, `whereNot()`, `selectCondition()` and `where(true)` / `where(false)` (`1 = 1` / `1 = 0`) use the shared `@spinajs/orm-sql` spelling unchanged; see [Statements](../orm-sql/03-statements.md) and [Query compilers](../orm-sql/02-query-compilers.md).
12. **Quoting**: `IdentifierQuoter` is `BacktickIdentifierQuoter` (`` `name` ``, embedded backticks doubled; `quoteQualified('db.t')` gives `` `db`.`t` ``). `LiteralQuoter` is `SqlLiteralQuoter`: strings with doubled `'`, booleans as `1` / `0`, dates through the datetime converter. Literals are used where bindings cannot go, eg. view bodies.

```ts
// whereInSet('Roles', ['admin', 'editor']) on SQLite
// WHERE ((instr(',' || IFNULL(`Roles`, '') || ',', ?) > 0) OR (instr(',' || IFNULL(`Roles`, '') || ',', ?) > 0))
// bindings: [',admin,', ',editor,']
```

### Query plans

`driver.explain(sql, bindings)` runs `EXPLAIN QUERY PLAN`, which plans the statement without executing it, and returns a `QueryPlan`. `normalizeSqlitePlan(rows)` builds the tree from the rows; call it from a subclass that fetches the plan itself.

```ts sample
import { DI } from '@spinajs/di';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

export async function usesAnIndex(email: string): Promise<boolean> {
  const driver = DI.resolve<SqliteOrmDriver>('OrmConnection', ['main'])!;
  const plan = await driver.explain('SELECT * FROM customers WHERE Email = ?', [email]);

  // { label: 'SEARCH customers', detail: 'USING INDEX customers_email (Email=?)' }, or { label: 'SCAN customers' }
  return plan.root.children[0].label.startsWith('SEARCH');
}
```

It accepts one `SELECT` or `WITH` statement and throws `InvalidArgument` for anything else. It runs outside the transaction in scope, on a read handle when there is one. With no read handles (`:memory:`, `Pool.Max: 1`) it waits for the open transaction to end, so never await it inside one. Slow-query capture calls it for you; see [Plans: sqlite](../orm/13-observability-and-resilience.md#plans-sqlite).

### SQL fragments

`driver.Container.resolve(SqlExpressions)` is `SqliteSqlExpressions`. Its methods return SQL text for expressions that differ per engine: `castText()`, `datetimeText()`, `contains()`, `equalsExactly()`, `readableDatetime()`, `concat()` and `rowLock()`. The table with each engine's spelling is in [Dialect expressions](../orm/17-sql-helpers.md#dialect-expressions). Two of them are special on SQLite:

- `datetimeText(x)` returns `x` unchanged, because datetimes are stored as text.
- `rowLock()` returns an empty string: SQLite has no row locks, so `forUpdate()` and `forShare()` add nothing. Lock the database with [`lockTableShared()`](03-transactions.md#important-behaviour) or `BEGIN IMMEDIATE`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].AliasSeparator` | `string` | `$` | | Wraps generated table aliases: `` `$users$` ``. SQLite accepts `$` in quoted names. |

## Services and extension points

All registered by `SqliteOrmDriver.resolve()` in the connection's child container; new instance per resolve, except `SqlExpressions`: one per connection.

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Sort clause | `OrderByQueryCompiler`, constructor `(builder: OrderByBuilder)` | `SqliteOrderByCompiler` (exported) | `SqlOrderByQueryCompiler` from `@spinajs/orm-sql` (direction copied as given) | Subclass `SqliteOrderByCompiler`; override `compile()`. |
| Join | `JoinStatement`, constructor `(options: IJoinStatementOptions)` | `SqlLiteJoinStatement` (exported) | `SqlJoinStatement` | Subclass `SqlLiteJoinStatement`; override `build()`. |
| Set membership | `InSetStatement`, constructor `(column, values, not, tableAlias, model?)` | `SqliteInSetStatement` (exported) | `SqlInSetStatement` (portable `LIKE`) | Subclass `SqliteInSetStatement`, or extend `InSetStatement` from `@spinajs/orm`; implement `build()` and `clone()`. |
| Value list | `InStatement`, constructor `(column, values, not, builder)` | `SqliteInStatement` (exported) | `SqlInStatement` (always `IN (?,...)`) | Subclass `SqliteInStatement` or `SqlInStatement`; override `listExpression(column)`, `listBinding(values)` or the `listThreshold` field. |
| Prefix match | `StartsWithStatement`, constructor `(column, prefix, tableAlias, model?)` | `SqliteStartsWithStatement` (exported) | `SqlStartsWithStatement` (`LIKE ? ESCAPE '~'`, case-insensitive for ASCII on SQLite) | Subclass `SqliteStartsWithStatement`, or extend `StartsWithStatement` from `@spinajs/orm`; implement `build()` and `clone()`. |
| Database clock | `ClockQueryCompiler` | `SqliteClockQueryCompiler` (exported) | | Subclass it and override `now()`, `ago()` or `epochMillis()`; register it `.as(ClockQueryCompiler)` in `resolve()`. Keep `now()` in the converter's text format. |
| Text cast | `TextWrapper` | `SqlTextWrapper` (shared) | | Subclass `SqlTextWrapper`; override `textType()`. |
| Limit / offset | `LimitQueryCompiler` | `SqliteLimitQueryCompiler` (exported) | `SqlLimitQueryCompiler` (MySQL's `LIMIT 18446744073709551615`) | Subclass `SqliteLimitQueryCompiler`; override `compile()` or `offsetWithoutLimit()`. |
| Recursive CTE | no token of its own: the select compiler's `recursive(builder)` | `SqlWithRecursiveCompiler.recursive()`, mixed into `SqlSelectQueryCompiler` | | Extend `SqlSelectQueryCompiler`, override `recursive(builder)`, register it `.as(SelectQueryCompiler)`. |
| SQL fragments | `SqlExpressions` | `SqliteSqlExpressions` (exported) | | Subclass it, override one method, and register it `.as(SqlExpressions)`. |
| Identifiers | `IdentifierQuoter` | `BacktickIdentifierQuoter` from `@spinajs/orm-sql` | | Subclass `IdentifierQuoter` from `@spinajs/orm`, implement `quote()`; see [Identifier and literal quoting](../orm-sql/04-identifier-and-literal-quoting.md). Hard-coded backticks in `SqliteInsertQueryCompiler` and `SqliteColumnCompiler` stay. |
| Literals | `LiteralQuoter` | `SqlLiteralQuoter` | | Subclass; override `quoteString()`, `quoteBoolean()`, `quoteDate()`. |

### Sort clause: custom implementation

Sort `NULL`s last in both directions, as PostgreSQL does for `ASC`. SQLite has `NULLS LAST` since 3.30.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { ICompilerOutput, OrderByQueryCompiler } from '@spinajs/orm';
import { SqliteOrderByCompiler, SqliteOrmDriver } from '@spinajs/orm-sqlite';

@NewInstance()
export class NullsLastOrderByCompiler extends SqliteOrderByCompiler {
  public compile(): ICompilerOutput {
    const output = super.compile();
    return { ...output, expression: (output.expression ?? '').replace(/ (ASC|DESC)(?=,|$)/g, ' $1 NULLS LAST') };
  }
}

@Injectable('orm-driver-sqlite-nulls-last')
@NewInstance()
export class NullsLastSqliteDriver extends SqliteOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(NullsLastOrderByCompiler).as(OrderByQueryCompiler);
  }
}
```

### Set membership: custom implementation

Match set members case-insensitively, so `Admin` in the column matches `admin` in the query. The whole expression changes, so this extends `InSetStatement` rather than `SqliteInSetStatement`.

```ts sample
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { IdentifierQuoter, InSetStatement, IQueryStatement, IQueryStatementResult, SET_DELIMITER } from '@spinajs/orm';
import { _columnWrap } from '@spinajs/orm-sql';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

@NewInstance()
export class NoCaseInSetStatement extends InSetStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const column = _columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate);
    const bindings: string[] = [];

    const expressions = this.values().map((value) => {
      bindings.push(`${SET_DELIMITER}${value.toLowerCase()}${SET_DELIMITER}`);
      return `(instr(lower('${SET_DELIMITER}' || IFNULL(${column}, '') || '${SET_DELIMITER}'), ?) > 0)`;
    });

    return { Bindings: bindings, Statements: [this.combine(expressions)] };
  }

  public clone(): IQueryStatement {
    const copy = new NoCaseInSetStatement(this._column, this._val, this._not, this._tableAlias!, this._model);
    // a clone is built with `new`, so the injected quoter has to be carried over
    copy.Quoter = this.Quoter;
    return copy;
  }
}

@Injectable('orm-driver-sqlite-nocase-sets')
@NewInstance()
export class NoCaseSetsSqliteDriver extends SqliteOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(NoCaseInSetStatement).as(InSetStatement);
  }
}
```

## Important behaviour

- Every sort entry is rendered, in call order; `RawQuery` sorts are not handled.
- All join methods build as in `SqlJoinStatement`, apart from the alias of a nested `populate()`; the core's `populate()` uses `LEFT JOIN`.
- Set membership never matches a `NULL` column, so `whereNotInSet` returns rows whose column is `NULL`.
- `skip()` without `take()` renders `LIMIT -1 OFFSET ?`.
- `like` comparisons follow SQLite: case-insensitive for ASCII letters only.
- `whereIn()` / `whereNotIn()` with more than 1000 strings or numbers binds the list as one JSON parameter, `` `col` IN (SELECT value FROM json_each(?)) ``, so a key list is not capped by the 32766-parameter limit. Values are converted first (a `Date` becomes ISO text, or Unix seconds for a numeric column; a `boolean` `1` / `0`); a list still holding anything else, eg. `null` or a `Buffer`, keeps one `?` per value.
- `whereStartsWith()` is case-sensitive (`GLOB`), unlike a `like` comparison.
- `driver.clock().now()` is evaluated by SQLite in UTC; the process time zone does not matter.

## Best practices

- Add a unique column as the last sort when paging, so rows with equal sort values keep their order between pages.
- Use `whereInSet()` for `@Set()` columns; never a `LIKE '%value%'`, which matches prefixes and substrings.

## Patterns and antipatterns

```ts
// Don't: sort in memory what the database can sort
const rows = await Article.select().order('Views', SortOrder.DESC);
rows.sort((a, b) => b.Views - a.Views || a.Title.localeCompare(b.Title));

// Do: ORDER BY `Views` DESC, `Title` ASC
await Article.select().order('Views', SortOrder.DESC).order('Title', SortOrder.ASC);
```

## Examples

### Find editors among users whose roles are stored as a set

```ts sample
import { Connection, Model, ModelBase, Primary, Set } from '@spinajs/orm';

@Connection('main')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Login: string;

  @Set()
  public Roles: string[];
}

export async function editors() {
  // instr(',' || IFNULL(`Roles`, '') || ',', ',editor,') > 0
  return await User.where('Login', 'like', '%').whereInSet('Roles', ['editor']);
}
```

### Delete expired sessions by the database clock

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';

export async function purgeExpiredSessions() {
  const driver = DI.resolve<OrmDriver>('OrmConnection', ['main'])!;

  // DELETE FROM `sessions` WHERE `ExpiresAt` <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  return await driver.del().from('sessions').where('ExpiresAt', '<=', driver.clock().now());
}
```

### Page through invoices

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('main')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Number: string;
}

export async function invoicePage(page: number, size = 50) {
  // ORDER BY `Id` DESC LIMIT ? OFFSET ?
  return await Invoice.select().orderByDescending('Id').take(size).skip(page * size);
}
```

## Related

- [Query builder](../orm/05-query-builder.md): `order()`, joins, `take()` / `skip()`.
- [Filtering](../orm/28-filtering.md#conditions): `whereInSet()`.
- [Statements](../orm-sql/03-statements.md): statement tokens and the `clone()` contract.
- [Identifier and literal quoting](../orm-sql/04-identifier-and-literal-quoting.md): `BacktickIdentifierQuoter`, `SqlLiteralQuoter`.
- [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md): more driver-subclass recipes for SQLite.
