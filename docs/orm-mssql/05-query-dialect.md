# Query dialect

How `MsSqlOrmDriver` writes the parts of a query that T-SQL spells differently from the shared SQL layer: identifiers, table names, paging, sorting, limited deletes, long `IN` lists, set membership, prefix matches, text casts, `now()` and inlined literals. Each part is a class registered in the connection's child container, so each can be replaced on its own.

## How it works

A select such as `Order.where('Status', 'paid').orderBy('PaidAt').take(20).skip(40)` compiles like this:

1. `SqlSelectQueryCompiler` (shared) assembles `SELECT ... FROM ... WHERE ... ORDER BY ... <limit>` and resolves each part from the driver's container.
2. **Identifiers.** Every compiler quotes through `IdentifierQuoter`, which is `BracketIdentifierQuoter`: `[name]`, with an embedded `]` doubled. `quoteQualified('dbo.users')` gives `[dbo].[users]`.
3. **Table name.** `MsSqlTableAliasCompiler.compile(builder)` writes `[database].` when the builder carries a database (model queries carry the connection's `Database`; `driver.select().from('t')` does not), `[schema].` when `Options.Schema` is set (`[dbo].` when it is not and the builder carries a database, because SQL Server reads a two-part `[database].[table]` as schema `database`), then `[table]`, then ` as [alias]` when the builder has an alias. Generated aliases use the `#` separator: `[#orders#]`.
4. **Joined tables.** `MsSqlJoinStatement` names a joined table (a populated relation, `leftJoin()` and the other joins) with the same rule and the joined model's connection: `LEFT JOIN [shop].[dbo].[customers] as [#Customer#]`. A model on another database of the server keeps that database. The joined columns come back under this driver's alias separator, `#` (`#Customer#.Name`), and the ORM nests them into the populated relation under that separator.
5. **Sort.** The shared `SqlOrderByQueryCompiler` writes ` ORDER BY [column] ASC|DESC` for every sort, comma-separated (`getSorts()`).
6. **Paging.** `MsSqlLimitCompiler` writes ` OFFSET ? ROWS FETCH NEXT ? ROWS ONLY` with bindings `[max(offset, 0), limit]` when `limit > 0`, and ` OFFSET ? ROWS` alone when only `skip()` was called. When the query has no sort it first writes ` ORDER BY (SELECT NULL)`, because T-SQL rejects `OFFSET` without `ORDER BY`.
7. `executeOnDb()` strips backticks and renames placeholders; see [Executing statements](02-executing-statements.md).

Result for the example, with `Database: 'shop'` and `Options.Schema: 'dbo'` on the connection:

```sql
SELECT * FROM [shop].[dbo].[orders] WHERE [Status] = @p0 ORDER BY [PaidAt] ASC OFFSET @p1 ROWS FETCH NEXT @p2 ROWS ONLY
```

### Other statements

| Builder call | Class | T-SQL |
| --- | --- | --- |
| `driver.select().from('t').forUpdate()` / `.forShare()` | `MsSqlSelectQueryCompiler` | `SELECT * FROM <table> WITH (UPDLOCK, ROWLOCK) ...` / `WITH (REPEATABLEREAD, ROWLOCK)`: a table hint after the table; the locks last until the transaction ends |
| `driver.del().from('t').where(...).take(n)` | `MsSqlDeleteQueryCompiler` | `DELETE TOP (n) FROM <table> WHERE ...` (no `TOP` without a limit) |
| `whereInSet('Roles', ['admin'])` | `MsSqlInSetStatement` | `(CHARINDEX(?, ',' + ISNULL([Roles], '') + ',') > 0)`, bound `',admin,'` |
| `avg('Age', 'average')` | `MsSqlColumnMethodStatement` | `AVG([Age] * 1.0) as [average]`: `AVG` of an integer column is an integer in T-SQL, so the fraction would be lost. In raw SQL write the `* 1.0` yourself |
| `whereNotInSet('Roles', ['admin', 'editor'])` | `MsSqlInSetStatement` | `(NOT (...) AND NOT (...))` |
| `whereInSet('Roles', [])` / negated | `MsSqlInSetStatement` | `(1 = 0)` / `(1 = 1)` |
| `whereStartsWith('Path', 'docs[1]/')` | `MsSqlStartsWithStatement` | `[Path] LIKE ? ESCAPE '~'`, bound `'docs~[1]/%'`; `[` is escaped as well, since T-SQL `LIKE` reads it as a character class; whether case variants match follows the column's collation |
| `where('Name', 'like', LikeLiteral.contains('docs[1]'))` | `MsSqlWhereStatement` | `[Name] LIKE ? ESCAPE '~'`, bound `'%docs~[1]%'`; `[` is escaped as for `whereStartsWith()` |
| `whereIn('Id', [1, 2])` | `MsSqlInStatement` | `[Id] IN (?,?)` |
| `whereIn('Id', list)` with more than 200 strings or numbers | `MsSqlInStatement` | `[Id] IN (SELECT [value] FROM OPENJSON(?))`, bound `JSON.stringify(list)`; `whereNotIn()` writes `NOT IN` |
| `whereIn('Id', [])` / `whereNotIn('Id', [])` | shared `SqlInStatement` | `1 = 0` / `1 = 1` |
| `where(true)` / `where(false)` | shared | `1 = 1` / `1 = 0`; T-SQL has no boolean literal |
| `where(Wrapper.Text('Id'), '=', '1')`, `whereIn(Wrapper.Text('Id'), ...)` | `MsSqlTextWrapper` | `CAST([Id] AS NVARCHAR(4000)) = ?` |
| `where(Wrapper.Number('Value'), '>', 9)` | `MsSqlNumberWrapper` | `TRY_CAST([Value] AS DECIMAL(38,10)) > ?` |
| `where(Wrapper.DateTime('At'), '<', value)` | `MsSqlDateTimeWrapper` | `CAST([At] AS DATETIMEOFFSET) < ?` |
| `where(Wrapper.Date('At'), '=', '2026-10-17')` | `MsSqlDateWrapper` | `CAST(SWITCHOFFSET(CAST([At] AS DATETIMEOFFSET), '+00:00') AS DATE) = ?`: the UTC date, whatever offset the value was stored with |
| `whereColumn('ParentRef', '=', outer(Wrapper.Text('Id')))` in a `whereExist()` sub-query | shared `SqlColumnCompareStatement` | `[c].[ParentRef] = CAST([p].[Id] AS NVARCHAR(4000))`, each side qualified by its own query's alias |
| `whereNot(function () { this.where('Flag', 'a'); })` | shared `SqlWhereQueryStatement` | `NOT ( [Flag] = ? )`; an empty group gives `1 = 0` |
| `selectCondition('isA', function () { this.where('Flag', 'a'); })` | shared `SqlColumnConditionStatement` | `CASE WHEN [Flag] = ? THEN 1 ELSE 0 END AS [isA]`, since T-SQL selects no predicate as a value |
| `where('At', '<=', driver.clock().now())` | `MsSqlClockQueryCompiler` | `[At] <= SYSDATETIMEOFFSET()`, no binding |
| `whereExist('Owner', ...)` | shared `SqlExistsQueryStatement` | `EXISTS (...)` with bracket-quoted correlation `[account].[id] = [#items#].[user_id]` |
| inlined value (views, `LiteralQuoter.quote()`) | `MsSqlLiteralQuoter` | `N'it''s'`, `1` / `0` for booleans |
| `withRecursive('parent_id', 'Id')`, a `@Recursive()` populate | `MsSqlSelectQueryCompiler.recursive()` | `WITH recursive_cte([Id],[parent_id]) AS ( <anchor> UNION ALL <recursive member> ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)`. No `RECURSIVE` keyword; no column list when no column is selected. See [Recursive queries](#recursive-queries) |

## Services and extension points

All registered in the driver's child container by `MsSqlOrmDriver.resolve()`; only `MsSqlStartsWithStatement`, `MsSqlWhereStatement`, `MsSqlClockQueryCompiler` and `MsSqlSqlExpressions` are exported. A replacement of another class extends the shared class from `@spinajs/orm-sql` or the abstract token from `@spinajs/orm`.

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Identifier quoting | `IdentifierQuoter`, new instance | `BracketIdentifierQuoter` | `BacktickIdentifierQuoter` (`@spinajs/orm-sql`, not valid T-SQL) | Extend `IdentifierQuoter`, implement `quote(name)`, register `.as(IdentifierQuoter)`. |
| Literal quoting | `LiteralQuoter`, new instance | `MsSqlLiteralQuoter` | `SqlLiteralQuoter` (`@spinajs/orm-sql`, `'...'` without `N`) | Extend `SqlLiteralQuoter`, override `quoteString()`, `quoteBoolean()` or `quoteDate()`, register `.as(LiteralQuoter)`. |
| Table names | `TableAliasCompiler` | `MsSqlTableAliasCompiler` | `SqlTableAliasCompiler` (no schema) | Implement `TableAliasCompiler.compile(builder, tbl?)`, register `.as(TableAliasCompiler)`. |
| Paging | `LimitQueryCompiler`, new instance | `MsSqlLimitCompiler` | `SqlLimitQueryCompiler` (`LIMIT`, not T-SQL) | Extend `SqlLimitQueryCompiler`, override `compile()`. The builder passed in is the select builder, so `getSorts()` is available. |
| Sorting | `OrderByQueryCompiler`, new instance | `SqlOrderByQueryCompiler` from `@spinajs/orm-sql` | | Extend `SqlOrderByQueryCompiler`, override `compile()`, register `.as(OrderByQueryCompiler)`. |
| Selects | `SelectQueryCompiler`, new instance | `MsSqlSelectQueryCompiler` (row locks as table hints, the T-SQL recursive CTE) | `SqlSelectQueryCompiler` (a lock clause after the select and `WITH RECURSIVE`, neither T-SQL) | Extend `SqlSelectQueryCompiler`, override `from()` or `recursive(builder)`. |
| Deletes | `DeleteQueryCompiler`, new instance | `MsSqlDeleteQueryCompiler` | `SqlDeleteQueryCompiler` (`LIMIT`, not T-SQL) | Extend `SqlDeleteQueryCompiler`, override `compile()` or `from()`. |
| Set membership | `InSetStatement`, new instance | `MsSqlInSetStatement` | `SqlInSetStatement` (portable `=` and `LIKE` patterns) | Extend `MsSqlInSetStatement` or `SqlInSetStatement`, override `membership(column, value)`, register `.as(InSetStatement)`. |
| `whereIn()` lists | `InStatement`, new instance | `MsSqlInStatement` (`listThreshold = 200`, `OPENJSON`) | `SqlInStatement` (always `IN (?, ...)`) | Extend `SqlInStatement`; set `listThreshold`, override `listExpression(column)` and `listBinding(values)`. |
| Prefix match | `StartsWithStatement`, new instance | `MsSqlStartsWithStatement` | `SqlStartsWithStatement` (does not escape `[`) | Extend `MsSqlStartsWithStatement` (exported from `@spinajs/orm-mssql`) and override `pattern()`, calling `super.pattern()` to keep the `[` escape; register `.as(StartsWithStatement)`. |
| Where conditions, `LikeLiteral` | `WhereStatement`, new instance | `MsSqlWhereStatement` | `SqlWhereStatement` (does not escape `[`) | Extend `MsSqlWhereStatement` (exported from `@spinajs/orm-mssql`), override `escapeLike(text)` calling `super.escapeLike(text)`, or `build()`; register `.as(WhereStatement)`. Keep the `(column, operator, value, builder)` constructor, which the builder calls. |
| Aggregates | `ColumnMethodStatement`, new instance | `MsSqlColumnMethodStatement` | `SqlColumnMethodStatement` (an integer `AVG` for an integer column) | Extend `SqlColumnMethodStatement`, override `argument(column)`. |
| Text cast | `TextWrapper`, new instance | `MsSqlTextWrapper` (`NVARCHAR(4000)`) | `SqlTextWrapper` (`TEXT`) | Extend `SqlTextWrapper`, override `textType()`. |
| Number cast | `NumberWrapper`, new instance | `MsSqlNumberWrapper` (`TRY_CAST(... AS DECIMAL(38,10))`) | `SqlNumberWrapper` (`CAST`, which fails on text that is no number) | Extend `SqlNumberWrapper`, override `cast(column)`. |
| Date casts | `DateWrapper`, `DateTimeWrapper`, new instances | `MsSqlDateWrapper`, `MsSqlDateTimeWrapper` | `SqlDateWrapper` (`DATE()`), `SqlDateTimeWrapper` (`DATETIME()`), not T-SQL | Extend `SqlDateWrapper` or `SqlDateTimeWrapper`, override `wrap()`; see the [sample](../orm-sql/03-statements.md#services-and-extension-points). |
| `driver.clock()` | `ClockQueryCompiler` | `MsSqlClockQueryCompiler` (`now()`: `SYSDATETIMEOFFSET()`) | | Extend `MsSqlClockQueryCompiler`, override `now()`, `ago()` or `epochMillis()`, register it `.as(ClockQueryCompiler)` in `resolve()`. |
| Cast, substring and comparison fragments | `SqlExpressions` | `MsSqlSqlExpressions`: `castText()` as `CAST(x AS NVARCHAR(n))` (`MAX` without a length), `datetimeText()` as `CONVERT(varchar(23), x, 121)`, `contains()` as `CHARINDEX`, `equalsExactly()` with a `BIN2` collation and a length check, `concat()` as `CONCAT`; `rowLock()` is empty, because the lock is a table hint | | Extend `MsSqlSqlExpressions`, register `.as(SqlExpressions)`. The full table is in [SQL helpers](../orm/17-sql-helpers.md#dialect-expressions). |
| Recursive CTE | no token of its own: the select compiler's `recursive(builder)` | `MsSqlSelectQueryCompiler.recursive()` | `SqlWithRecursiveCompiler.recursive()`, mixed into `SqlSelectQueryCompiler` (`WITH RECURSIVE`, not T-SQL) | Extend `SqlSelectQueryCompiler`, override `recursive(builder)`, register `.as(SelectQueryCompiler)`. |

### Paging: custom implementation

Extend `SqlLimitQueryCompiler` and override `compile()`. This one sorts unsorted pages by the first column instead of the neutral `(SELECT NULL)`, so the page order is stable:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { ICompilerOutput, IOrderByBuilder, LimitQueryCompiler } from '@spinajs/orm';
import { SqlLimitQueryCompiler } from '@spinajs/orm-sql';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

@NewInstance()
export class StablePagingLimitCompiler extends SqlLimitQueryCompiler {
  public compile(): ICompilerOutput {
    const { limit = 0, offset = 0 } = this._builder.getLimits();

    if (limit <= 0 && offset <= 0) {
      return { bindings: [], expression: '' };
    }

    const sorted = (this._builder as unknown as IOrderByBuilder).getSorts().length > 0;
    const order = sorted ? '' : ' ORDER BY 1';

    return limit > 0
      ? { bindings: [Math.max(offset, 0), limit], expression: `${order} OFFSET ? ROWS FETCH NEXT ? ROWS ONLY` }
      : { bindings: [offset], expression: `${order} OFFSET ? ROWS` };
  }
}

@Injectable('orm-driver-mssql-paging')
@NewInstance()
export class PagingMsSqlDriver extends MsSqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(StablePagingLimitCompiler).as(LimitQueryCompiler);
  }
}
```

### Literal quoting: custom implementation

`MsSqlLiteralQuoter` writes strings as `N'...'` and refuses backticks. Replace it to change how inlined values look, for example to write dates as ODBC literals in view bodies:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { LiteralQuoter } from '@spinajs/orm';
import { SqlLiteralQuoter } from '@spinajs/orm-sql';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';
import { DateTime } from 'luxon';

@NewInstance()
export class OdbcDateLiteralQuoter extends SqlLiteralQuoter {
  protected quoteString(value: string): string {
    if (value.includes('`')) {
      throw new Error('a value containing a backtick cannot be inlined on MSSQL');
    }
    return `N'${value.replace(/'/g, "''")}'`;
  }

  protected quoteDate(value: Date | DateTime): string {
    const date = value instanceof Date ? DateTime.fromJSDate(value) : value;
    return `{ts '${date.toUTC().toFormat('yyyy-MM-dd HH:mm:ss')}'}`;
  }
}

@Injectable('orm-driver-mssql-odbc-dates')
@NewInstance()
export class OdbcDatesMsSqlDriver extends MsSqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(OdbcDateLiteralQuoter).as(LiteralQuoter);
  }
}
```

## Important behaviour

- **An unsorted page has no defined order.** `take()`, `first()` and `skip()` without `orderBy()` get `ORDER BY (SELECT NULL)`, which SQL Server accepts but which does not keep the order stable between pages.
- **`skip()` without `take()` skips rows** with `OFFSET ? ROWS` and returns all the rest.
- **`del().take(n)` deletes any `n` matching rows.** `DELETE TOP (n)` takes no `ORDER BY`. Without `take()` the statement is a plain `DELETE`.
- **Every backtick is removed** from the statement text before sending. `MsSqlLiteralQuoter` throws `InvalidArgument` for a value containing one, instead of letting it vanish.
- **`whereInSet()` throws `InvalidArgument`** for a value containing the set delimiter `,`.
- **The schema prefix applies to every table.** One connection has one `Options.Schema`; for a table in another schema, use a second connection or a `RawQuery`.
- **Long `whereIn()` lists use `OPENJSON`.** More than 200 strings or numbers compile to `[col] IN (SELECT [value] FROM OPENJSON(?))` with the list as one JSON parameter, which needs database compatibility level 130 or later. `OPENJSON` returns `nvarchar`, so SQL Server converts per row instead of seeking an index. After value conversion, a list holding any other value (a `null`, a boolean, `NaN`) stays `IN (?, ...)`.
- **The threshold is 200, not the shared 1000**, so two long lists and the rest of the query stay under SQL Server's 2100 parameters. A single query with more bindings than that is refused by the server; only multi-row inserts are split by `MaxBindings`.
- **`Wrapper.Text()` casts to `NVARCHAR(4000)`.** A value longer than 4000 characters is cut by the cast.
- **`Wrapper.Number()` keeps 10 digits after the point.** Text that is no decimal number, one with an exponent included, reads as `NULL` and matches no comparison.

### Recursive queries

`withRecursive()` and a `@Recursive()` populate compile to the T-SQL form: `WITH recursive_cte(...) AS ( <anchor> UNION ALL <recursive member> ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)`.

- **The walk stops at 1000 levels.** SQL Server's own default is 100. 1000 is MySQL's limit, and it turns a cycle in the data (a row that is its own ancestor) into an error instead of a statement that runs until a timeout. A deeper tree or a cycle rejects with an `OrmException` whose cause is the server's `The statement terminated. The maximum recursion 1000 has been exhausted before statement completion.`, and no row is returned.
- **`distinct()` is refused** with `NotSupported` before anything is sent: T-SQL forbids `DISTINCT` in the recursive member, and both members carry the select list.
- **Paging, ordering and aggregates are refused on every dialect** (see [the query builder](../orm/05-query-builder.md)). T-SQL also forbids `TOP`, outer joins, `GROUP BY`, `HAVING` and aggregates in the recursive member.
- **A where condition filters the anchor only.** `where('Id', 1)` picks the root rows; the recursive member has no condition, so a sub-query in a where never reaches it.
- **A recursive query runs only as a statement of its own.** T-SQL allows a CTE only at the start of a statement and `OPTION` only at its end. A recursive builder used as a sub-select (`whereIn('Id', recursive)`, `whereExist(recursive)`) or as a view body (`createView(...).as(recursive)`) is refused with `NotSupported` before anything is sent. Run the recursive query first and pass its keys: `whereIn('Id', rows.map((r) => r.Id))`.
- **A view cannot hold a recursive query.** A view cannot carry `OPTION (MAXRECURSION 1000)`, and without it a query over the view would fail on a tree deeper than 100 levels, so the view compiler refuses the body. A view over a hand-written `RawQuery` body is sent as written.

## Best practices

- Put `orderBy()` on every paged builder query, on a unique column for stable pages.
- Prefer bindings over inlined literals; inlining happens only where SQL Server forbids parameters, such as view bodies.

## Patterns and antipatterns

```ts
// Don't: without a sort, rows can move between pages
const page = await driver.select().from('orders').take(20).skip(40);

// Do
const page = await driver.select().from('orders').orderBy('Id').take(20).skip(40);
```

## Examples

### Page through orders by payment date

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('mssql')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public Status: string;

  public PaidAt: Date;
}

export async function paidOrders(page: number, size = 20) {
  // a sort keeps the pages of OFFSET ... FETCH stable
  return await Order.where('Status', 'paid').orderByDescending('PaidAt').take(size).skip(page * size);
}
```

### Sort a customer list by last and first name

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function customers() {
  const driver = DI.get(Orm)!.Connections.get('mssql')!;

  // ORDER BY [LastName] ASC, [FirstName] ASC
  return await driver.select().from('customers').orderBy('LastName').orderBy('FirstName');
}
```

### Find users with a role in a set column

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function editors() {
  const driver = DI.get(Orm)!.Connections.get('mssql')!;
  return await driver.select().from('users').whereInSet('Roles', ['editor', 'admin']);
}
```

## Related

- [Query compilers](../orm-sql/02-query-compilers.md): every compiler token and the shared classes.
- [Statements](../orm-sql/03-statements.md): `InSetStatement` and the `clone()` contract.
- [Identifier and literal quoting](../orm-sql/04-identifier-and-literal-quoting.md): the quoter contracts.
- [Query builder](../orm/05-query-builder.md): `orderBy()`, `take()`, `skip()`.
- [Filtering](../orm/28-filtering.md#conditions): `whereInSet()`.
- [Extending the driver](08-extending-the-driver.md): the full token list and replacement rules.
