# Statements

A statement is one SQL fragment with its bindings: a `WHERE` predicate, a selected column, a join, a group key. Builders collect statements; compilers build and join them. Read this page to see what each shipped statement emits, to change one for a dialect, or to add a statement of your own.

## How it works

1. **Creation.** A builder method resolves an abstract statement token from `builder.Container` with its constructor arguments, eg. `where('Status', 'paid')` runs `container.resolve(WhereStatement, ['Status', '=', 'paid', builder])`. The driver's container returns its registered class, by default the `Sql*` class `SqlDriver.resolve()` bound.
2. **Collection.** The builder stores the statement in one of its lists: where statements (`builder.Statements`), columns, join statements, group statements, or the recursive CTE. A `where` statement gets `AND`, or `OR` from an `orWhere*()` method, as its `Boolean`.
3. **Alias stamping.** `SelectQueryBuilder.setAlias()` writes the alias onto every column, join and where statement it owns. Statements that hold the builder read `builder.TableAlias` at build time instead.
4. **Build.** At compile time the compiler calls `statement.build()`, which returns `IQueryStatementResult`: `{ Statements: string[]; Bindings: any[] }`. The `WHERE` compiler joins built fragments with each statement's own `Boolean`.
5. **Clone.** `SelectQueryBuilder.clone()` and `WhereBuilder.clone()` call `statement.clone(newBuilder)` on every statement. A statement that holds a builder rebinds to the one it is handed. `SelectQueryBuilder.clone()` calls `statement.clone()` with no builder for a statement merged in from a relation query, which keeps that query's alias.

`IQueryStatement` (from `@spinajs/orm`):

```ts
interface IQueryStatement {
  TableAlias: string;
  Boolean: WhereBoolean; // connector before this statement in WHERE / HAVING
  OnJoin?: boolean; // set by whereOnJoin()
  Scope?: boolean; // a condition the ORM added, compiled ANDed with the others as one group
  readonly IsAggregate?: boolean; // a condition on an aggregate column: it compiles into HAVING
  RowFilter?: boolean; // set by a query middleware; the recursive member of a CTE keeps it
  RelationGroup?: boolean; // the group the conditions of a nested relation were merged in as
  MergedInto?: SelectQueryBuilder; // the select that took it over from another builder; its clone() does not rebind the statement
  nested?(): readonly IQueryStatement[]; // the statements this one holds: a group's conditions, a join's ON conditions
  readonly SubQuery?: SelectQueryBuilder; // the select it compiles into its own SQL
  build(): IQueryStatementResult;
  clone(parent?: QueryBuilder | SelectQueryBuilder | WhereBuilder<any>): IQueryStatement;
}
```

Every abstract token extends `QueryStatement`, which implements everything but `build()`. Its `clone()` returns a copy with every field of the statement, marks included. A statement that reads its builder, or holds a nested one, overrides `clone()`, takes the protected `copy()` and moves those fields to `parent`.

## Statement classes

| Token | `@spinajs/orm-sql` class | Created by | SQL | Clone |
| --- | --- | --- | --- | --- |
| `WhereStatement` | `SqlWhereStatement`; `MsSqlWhereStatement` in its driver | `where(column, [op,] value)`, `whereNull`, `whereNotNull` | `` `alias`.`col` <OP> ? ``; `` `alias`.`col` [NOT] BETWEEN ? AND ? `` for the `between` / `not between` operators; a `LikeLiteral` value is `` `col` LIKE ? ESCAPE '~' ``, bound its pattern with `escapeLike(text)` applied | rebinds `_builder`; a `RawQuery` value is inlined with its bindings instead of a `?` |
| `WhereQueryStatement` | `SqlWhereQueryStatement` | `where(function () { ... })`, `whereNot(function () { ... })` | `( <nested where> )`, `NOT ( <nested where> )`; an empty negated group is `1 = 0` | clones the nested `WhereBuilder` onto the parent, keeps the negation |
| `LazyQueryStatement` | `SqlLazyQueryStatement` | `where(Lazy)`, correlated `EXISTS` | the callback's statements, built at compile time | rebinds `context` |
| `RawQueryStatement` | `SqlRawStatement` | `where(RawQuery)`, `where(true)`, `where(false)` | the query verbatim; `where(true)` is `1 = 1` and `where(false)` is `1 = 0` | no builder |
| `InStatement` | `SqlInStatement` | `whereIn`, `whereNotIn` with values | `` `col` [NOT] IN (?,?) ``; a dialect may bind a list longer than `listThreshold` as one parameter; a `NaN` in the list throws `InvalidArgument` in the base `InStatement` constructor | rebinds `_builder` |
| `InQueryStatement` | `SqlInQueryStatement` | `whereIn`, `whereNotIn` with a sub-select | `` `col` [NOT] IN ( <sub-select> ) `` | clones the sub-select, re-correlates, rebinds the owner |
| `ExistsQueryStatement` | `SqlExistsQueryStatement` | `whereExist`, `whereNotExists` | `[NOT] EXISTS ( <sub-select> )` | clones the sub-select, re-correlates |
| `ColumnCompareStatement` | `SqlColumnCompareStatement` | `whereColumn()` | `` `a`.`x` <OP> `b`.`y` ``; an `outer()` side through the correlation source, a `Wrap` side through its wrapper | rebinds `_builder` |
| `BetweenStatement` | `SqlBetweenStatement` | `whereBetween`, `whereNotBetween` | `` `col` [NOT] BETWEEN ? AND ? ``; both values are converted like those of `where()` | no builder |
| `InSetStatement` | `SqlInSetStatement` | `whereInSet`, `whereNotInSet` | see [Set membership](#set-membership) | no builder |
| `StartsWithStatement` | `SqlStartsWithStatement`; `SqliteStartsWithStatement`, `MsSqlStartsWithStatement` in their drivers | `whereStartsWith(column, prefix)` | `` `col` LIKE ? ESCAPE '~' ``, bound `escapeLikeValue(prefix) + '%'`; a dialect extends `pattern()` for its own wildcards; SQLite uses `` `col` GLOB ? `` instead, which is case-sensitive. A prefix that is not a string throws `InvalidArgument`. | no builder |
| `ExactlyStatement` | `SqlExactlyStatement` | `whereExactly(column, value)` | `` (`col` = ? AND <equalsExactly>) ``, bound `value` and then the bindings of the connection's `SqlExpressions.equalsExactly()`: a dialect changes the exact part there, not here. A value that is not a string throws `InvalidArgument`. | no builder |
| `ReadableDatetimeStatement` | `SqlReadableDatetimeStatement` | `whereReadableDatetime(column)` | the test of the connection's `SqlExpressions.readableDatetime()`, no bindings | no builder |
| `SessionSettingStatement` | `UnsupportedSessionSettingStatement`; `PostgresSessionSettingStatement` in its driver | `whereSessionSetting()`, `whereInSessionList()`, `whereInSessionRecords()`, `whereColumnIsSessionSetting()` | PostgreSQL: `current_setting('<setting>', true)`; the default throws `NotSupported` | rebinds `_builder` |
| `RoleMembershipStatement` | `UnsupportedRoleMembershipStatement`; `PostgresRoleMembershipStatement` | `whereMemberOfRole(role)` | PostgreSQL: `pg_has_role(?, 'MEMBER')`; the default throws `NotSupported` | rebinds `_builder` |
| `PolicyExistsStatement` | `UnsupportedPolicyExistsStatement`; `PostgresPolicyExistsStatement` | `wherePolicyExists(table, filter)` | PostgreSQL: a read of `pg_policy`; the default throws `NotSupported` | rebinds `_builder` |
| `ColumnStatement` | `SqlColumnStatement` | `select(column)`, `columns()` | `` `alias`.`col` as `name` ``, `*` | no builder |
| `ColumnRawStatement` | `SqlColumnRawStatement` | `select(RawQuery)` | the query verbatim | no builder |
| `ColumnConditionStatement` | `SqlColumnConditionStatement` | `selectCondition()` | `CASE WHEN <nested where> THEN 1 ELSE 0 END AS alias` | clones the nested `WhereBuilder` onto the parent |
| `ColumnMethodStatement` | `SqlColumnMethodStatement` | `min`, `max`, `sum`, `avg`, `count` | `` COUNT(`alias`.`col`) as `name` ``, `COUNT(*)` | no builder |
| `JoinStatement` | `SqlJoinStatement` | `innerJoin`, `leftJoin`, ..., `populate()` | see [Joins](#joins) | rebinds `_options.builder` |
| `GroupByStatement` | `SqlGroupByStatement` | `groupBy()` | `` `col` `` or a raw expression | no builder |
| `WithRecursiveStatement` | `SqlWithRecursiveStatement` | `withRecursive()`, `@Recursive` relations | the CTE members | rebinds `_query` |
| `DateWrapper`, `DateTimeWrapper` | `SqlDateWrapper`, `SqlDateTimeWrapper` | `Wrapper.Date(col)`, `Wrapper.DateTime(col)` in `where()` | `` DATE(`alias`.`col`) ``, `` DATETIME(`alias`.`col`) `` | not cloned (a wrapper is resolved at build time) |
| `TextWrapper` | `SqlTextWrapper`; `MySqlTextWrapper`, `MsSqlTextWrapper` in their drivers | `Wrapper.Text(col)` in `where()`, `whereIn()`, `whereNotIn()`, `whereColumn()` | `` CAST(`alias`.`col` AS TEXT) ``, `AS CHAR` (MySQL), `AS NVARCHAR(4000)` (MSSQL); the type comes from the protected `textType()` | not cloned (a wrapper is resolved at build time) |
| `NumberWrapper` | `SqlNumberWrapper`; `MySqlNumberWrapper`, `MsSqlNumberWrapper`, `PostgresNumberWrapper` in their drivers | `Wrapper.Number(col)` in `where()`, `whereIn()`, `whereNotIn()`, `whereColumn()` | `` CAST(`alias`.`col` AS DECIMAL(38,10)) ``, `AS DECIMAL(65,30)` (MySQL), `TRY_CAST(...)` (MSSQL), `CASE WHEN <numeric text> THEN CAST(... AS NUMERIC) END` (PostgreSQL); the expression comes from the protected `cast(column)` | not cloned (a wrapper is resolved at build time) |
| `LowerWrapper` | `SqlLowerWrapper` | `Wrapper.Lower(col)` in the same calls | `` LOWER(`alias`.`col`) `` | not cloned (a wrapper is resolved at build time) |

Constructor arguments of each token are listed in [Architecture](../orm/12-architecture.md#statement-classes).

### `SqlWhereStatement`

`build()` does, in order:

1. A column that names a relation of the model becomes the relation's `ForeignKey`.
2. A `RawQuery` value (`driver.clock().now()`, for one) is written in place of the `?` after the wrapped or quoted column, and its bindings become the statement's; no converter runs.
3. The `between` and `not between` operators, in any case, go to the protected `buildRange(column)`: it emits `<column> [NOT] BETWEEN ? AND ?` over the wrapped or quoted column and binds the two members of the value. Each member is converted as in steps 6 and 7, also for a `Wrap` column, where only the by-class converter applies. The core `where()` has already refused a value that is not a pair; see [Filtering](../orm/28-filtering.md#conditions).
4. A `Wrap` column is resolved as `container.resolve(wrap.Wrapper, [column, builder.TableAlias])` and its `wrap()` is the column expression. The value is bound unconverted.
5. Otherwise the column is quoted and alias-prefixed with `_columnWrap()`. An aggregate column (`IsAggregate`) is not prefixed; it goes to `HAVING`.
6. A `ModelBase` value becomes its primary key value. A composite key throws `InvalidArgument('cannot use model X as a where value: it has a composite primary key (A, B). Compare the key columns explicitly.')`.
7. Any other value goes through the column's declared converter, called with the options its decorator stored, or, failing that, the converter registered for the value's constructor name in `__orm_db_value_converters__` (a luxon `DateTime` is converted this way). Both receive the model's column descriptor, so a datetime bound against a numeric column becomes Unix seconds.
8. `IS NULL` and `IS NOT NULL` emit no `?` and no binding.

The operator is uppercased. Column existence is checked earlier, in the core `WhereStatement` constructor: an unknown column on a model throws `column X not exists in model Y`.

### Joins

`SqlJoinStatement.build()`:

- `JoinMethod.RECURSIVE` compiles as `INNER JOIN`; no method means `LEFT JOIN`.
- A `query` option (a `RawQuery`) is emitted verbatim after the method.
- Otherwise the source and join drivers are read from the model descriptors (or `builder.Driver` / `joinTableDriver`). Different driver classes throw `InvalidArgument('Cannot join models with different drivers. ...')`.
- A builder without an alias gets `<sep><table><sep>` (the driver's `AliasSeparator`), so joined columns stay unique. When a join of the query already uses that name, the protected `sourceAlias()` adds a number: `$folder_1$`.
- The source table is named by its alias. The joined table is named by the protected `qualifiedTable(driver, table, executing?)`, which prefixes the table with `tableQualifier(driver, executing?)` (by default `driver.Options.Database`; `executing` is the driver the statement runs on): `` `db`.`table` as `alias` ``. A dialect subclass overrides `tableQualifier()` to return a schema, or `undefined` for no prefix (`PostgresJoinStatement` does this), or overrides `qualifiedTable()` for a name of more parts (`MsSqlJoinStatement` writes `[db].[schema].[table]`).
- The ON clause is `source.sourceTablePrimaryKey = join.joinTableForeignKey`, plus, each bracketed and joined with `AND` by the protected `onConditions()`:
  - the `WHERE` of the join callback's sub-builder (built with `new SqlWhereCompiler()`), so a `LEFT JOIN` stays outer;
  - `whereOnJoin()` statements of a populated relation (`onStatements`);
  - the conditions query middlewares require of the joined table (a tenant filter), asked for on every build through `builder.joinConditions()`.
- `nestedJoins` are emitted inside parentheses before the outer `ON`: `LEFT JOIN ( a AS $A$ INNER JOIN b AS $A.B$ ON ... ) ON ...`; their bindings come first.

### Sub-queries and deferred statements

- `whereExist()`, `whereNotExists()`, `whereIn()` and `whereNotIn()` correlate a ready sub-query with the builder the call is made on (`correlateWith(this)`) when it has no correlation source. A sub-query already correlated with another query is refused with `InvalidArgument('<method>(): the sub-query is already correlated with another query; attach a clone() of it')`. `SelectQueryBuilder.clone()` copies the correlation source, so a clone taken **after** the first attach is refused too: to use one sub-query on two queries, `clone()` it **before** the first attach and attach each copy once.
- `SqlColumnCompareStatement` resolves `outer(column, levels)` with `outerBuilder()`: it follows that link `levels` times, each time from the query a nested group belongs to (`queryOf()`), and qualifies the column with `qualifierOf()` (the query's alias, else its table).
- `SqlExistsQueryStatement` and `SqlInQueryStatement` compile their sub-select with `toDB()` at build time and take its bindings.
- `SqlLazyQueryStatement.build()` clones its context builder, keeps its alias (only when it has one) and correlation source, clears columns, group by, joins and where, runs the callback on the clone and returns the clone's built statements. When the query the statement belongs to is not a select (an update or a delete), it runs the callback on a new `WhereBuilder` whose parent is its context, compiles that group with `SqlWhereCompiler` and returns it as one statement, bracketed when the group holds more than one. A group that compiles to nothing, or holds an aggregate column condition, throws `InvalidArgument`.
- `SqlWithRecursiveStatement.build()` compiles the anchor member (`clone().clearRecursive().clearJoins()`) and the recursive member (`clone().clearRecursive().clearWhere().setAlias('$recursive$')`, keeping only the top-level statements marked `RowFilter` and the soft-delete and archive filters `createQuery` added: `Scope` where statements on the model's `SoftDelete.DeletedAt` or `Archived.ArchivedAt` column, the ones `withDeleted()` / `withArchived()` remove; `confinesEveryLevel()` from `@spinajs/orm` decides) with a `RECURSIVE` join onto `recursive_cte` pushed onto that clone, so compiling leaves the query unchanged. `clearRecursive()` on both clones is what stops infinite recursion. The join is raw text (``INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.<rcKeyName> = `$recursive_cte$`.<pkName>``, quoted by the dialect), so the CTE reference is never qualified with the connection's `Database` or PostgreSQL `Options.Schema`: a qualified name would name a base table. The text is compiler-written, so it does not mark the compile as holding raw SQL. With no selected column the recursive member selects `` `$recursive$`.* `` instead of a bare `*`, which would also return the joined CTE's columns, and the statement's column list is empty, so the compiler writes no `recursive_cte(...)` list. Otherwise the list names each selected column by its output name: its alias, or its name when it has none, and a `selectCondition()` column by its alias. A selected `*` or a raw column (`select(new RawQuery(...))`) names no column that can be read without parsing SQL, so it also leaves the list empty and the CTE takes the anchor's output names.

### Set membership

`whereInSet()` tests membership in a `@Set()` column (values joined by `SET_DELIMITER`, `,`). The shared rules live in the core `InSetStatement`: `values()` rejects `null`, `undefined` and values containing the delimiter with `InvalidArgument`; `combine()` OR-s matches, AND-s `NOT` for a negation, and turns an empty list into `(1 = 0)` / `(1 = 1)`.

| Class | Per-value test | Registered by |
| --- | --- | --- |
| `SqlInSetStatement` | `` (`c` = ? OR `c` LIKE ? ESCAPE '~' OR ... ) `` — exact, first, last, middle | `SqlDriver`; used by PostgreSQL |
| `MySqlInSetStatement` | `FIND_IN_SET(?, col) > 0` | `@spinajs/orm-mysql` |
| `SqliteInSetStatement` | `instr(',' \|\| IFNULL(col,'') \|\| ',', ?) > 0` | `@spinajs/orm-sqlite` |
| `MsSqlInSetStatement` | `CHARINDEX(?, ',' + ISNULL(col,'') + ',') > 0` | `@spinajs/orm-mssql` |

The portable form escapes `~`, `%` and `_` with `escapeLikeValue()` and `LIKE_ESCAPE_CHARACTER` (`~`). The other three classes extend `SqlInSetStatement` and override only `membership()`, the test of one value.

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| Any statement token above | Builds one fragment | The `Sql*` class, or the dialect's subclass | Subclass it, register `.as(<token>)` in a driver subclass's `resolve()` after `super.resolve()` |
| A new statement token | A fragment the core has no builder method for | none | Declare an abstract token extending `QueryStatement`, implement it, register it, add a builder method through a prototype extension. See the [example](#add-whereendswith-to-every-select-builder). |
| `_columnWrap(quoter, column, tableAlias, isAggregate?)` | Quotes and alias-prefixes a column the way the shared statements do | exported function | Call it from your statement |
| `columnOrWrapSql(container, quoter, column, tableAlias, isAggregate?)` | As `_columnWrap()`, for a column that may be a `Wrap` (`DATE(...)`): the engine's wrap statement writes it | exported function | Call it when your statement takes a `string \| Wrap` column |
| `DateWrapper`, `DateTimeWrapper` | Column expression for `Wrapper.Date()` / `Wrapper.DateTime()` | `SqlDateWrapper` (`DATE(...)`), `SqlDateTimeWrapper` (`DATETIME(...)`) | Subclass, implement `wrap()`, register |
| `TextWrapper` | Column expression for `Wrapper.Text()` | `SqlTextWrapper` (`CAST(... AS TEXT)`) | Subclass, override `textType()` (as `MySqlTextWrapper` returns `CHAR`), register `.as(TextWrapper)` |
| `NumberWrapper` | Column expression for `Wrapper.Number()` | `SqlNumberWrapper` (`CAST(... AS DECIMAL(38,10))`) | Subclass, override `cast(column)` with an expression that does not fail on text that is no number, register `.as(NumberWrapper)` |
| `LowerWrapper` | Column expression for `Wrapper.Lower()` | `SqlLowerWrapper` (`LOWER(...)`) | Subclass, override `wrap()`, register `.as(LowerWrapper)` |
| `SqlInStatement` hooks | Bind a long value list as one parameter | `listThreshold` `1000`, `listExpression()` returns `null` (expanded `IN (?, ...)`), `listBinding()` returns JSON text | Subclass, override `listExpression(column)` to return the one-parameter predicate and `listBinding(values)` for its value; lower `listThreshold` when the engine's limit is lower. `valueConverter()` is the per-value conversion `build()` applies. |
| `SqlInSetStatement.membership(column, value)` | The test that a set holds one value | equality and three `LIKE` patterns | Return `{ sql, bindings }` for the quoted column and one value; `build()` keeps the value checks, the alias, `OR` / `NOT` and the empty list. |
| `SqlStartsWithStatement.pattern()` | The escaped prefix | `escapeLikeValue(prefix)` (`~`, `%`, `_`) | Override to escape more wildcards, as MSSQL escapes `[` |
| `SqlWhereStatement.escapeLike(text)` | The escaped text of a `LikeLiteral` | `escapeLikeValue(text)` (`~`, `%`, `_`) | Override to escape more wildcards, as `MsSqlWhereStatement` escapes `[` |

On MSSQL, extend `MsSqlWhereStatement` (exported by `@spinajs/orm-mssql`), not `SqlWhereStatement`: the latter does not escape `[`, which T-SQL's `LIKE` reads as a character class.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { DateWrapper } from '@spinajs/orm';
import { SqlDateWrapper } from '@spinajs/orm-sql';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

/** The date in Poland instead of the UTC date. */
@NewInstance()
export class PolishDateWrapper extends SqlDateWrapper {
  public wrap(): string {
    const column = this._tableAlias ? `${this.Quoter.quote(this._tableAlias)}.${this.Quoter.quote(this._value as string)}` : this.Quoter.quote(this._value as string);
    return `CAST(CAST(${column} AS DATETIMEOFFSET) AT TIME ZONE 'Central European Standard Time' AS DATE)`;
  }
}

@Injectable('orm-driver-mssql-dates')
@NewInstance()
export class DatesMsSqlDriver extends MsSqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(PolishDateWrapper).as(DateWrapper);
  }
}
```

## Important behaviour

- `clone()` copies every field, injected services such as `Quoter` included, without running the constructor. The copy has the class of the statement, so a subclass needs no `clone()` unless it adds a builder reference of its own. A class with `#private` fields, or with a field that holds a function bound to `this`, needs its own `clone()` too.
- A `clone()` that builds the copy with `new` instead bypasses DI: copy `Quoter` there, or the cloned statement throws on its first `quote()`.
- An empty `where(function () {})` group emits nothing; an empty `whereNot(...)` group emits `1 = 0`; an empty `selectCondition()` group emits `CASE WHEN 1 = 1 ...`.
- `selectCondition()` reads the selected `1` / `0` back as a boolean through the connection's `BooleanValueConverter`, so rows hold `true` / `false` on every driver; `asRaw()` keeps the driver's value.
- `SelectQueryBuilder.clone()` runs on every compile of a query with a `Lazy` where statement, and for every pagination count. Clone bugs are not rare-path bugs.
- Both `SelectQueryBuilder.clone()` and `WhereBuilder.clone()` set the marks (`Boolean`, `OnJoin`, `Scope`, `RowFilter`) on the cloned statement, so a `clone()` of yours that builds a new statement need not.
- `IsAggregate` is a field of `QueryStatement`. Set it in the constructor of your statement; a getter of that name in a subclass does not compile, and throws a `TypeError` in plain JavaScript.
- An aggregate column condition inside a nested group or a `Lazy` callback throws `InvalidArgument`: `HAVING` takes only conditions written on the query itself.
- Statements that hold no builder (`SqlBetweenStatement`, `SqlColumnStatement`, `SqlInSetStatement`, ...) carry the table alias as a value snapshotted at creation; `setAlias()` re-stamps it.
- `SqlInStatement` with an empty array emits `1 = 0` (`1 = 1` for `NOT IN`), because `IN ()` is a syntax error.
- `SqlInStatement` converts every value the way `SqlWhereStatement` does: through the model column's declared converter, else through the `__orm_db_value_converters__` entry named after the value's class; both are handed the model's column, so a `Date` or `DateTime` becomes Unix seconds for a numeric column and the dialect's datetime text otherwise. A wrapped column gets no column. A list longer than `listThreshold` (1000) whose converted values are all strings and finite numbers is bound as ONE parameter when the dialect overrides `listExpression()` (and `listBinding()` for its shape): `= ANY(?)` / `<> ALL(?)` with an array on PostgreSQL, `IN (SELECT value FROM json_each(?))` with JSON text on SQLite, `IN (SELECT [value] FROM OPENJSON(?))` on MSSQL, where `listThreshold` is 200. MySQL and any list with another value type keep the expanded `IN (?, ...)`.
- `SqlColumnMethodStatement` alias-prefixes its column when the query has an alias, because a joined table may have a column of the same name.
- `SqlInStatement` resolves a `Wrap` column (`Wrapper.Text()`) the way `SqlWhereStatement` does and converts its values by their class only: the column's declared converter does not apply to the wrapped expression.
- `SqlDateWrapper` and `SqlDateTimeWrapper` emit `DATE()` and `DATETIME()`. SQLite has both functions and keeps them. MySQL and PostgreSQL have `DATE()` only: their drivers register `MySqlDateTimeWrapper` (`CAST(col AS DATETIME(6))`) and `PostgresDateTimeWrapper` (`CAST(col AS TIMESTAMP)`). SQL Server has neither: its driver casts to `DATETIMEOFFSET`, and `Wrapper.Date()` gives the UTC date there.
- Values in DML statements are always bound with `?`, never interpolated.

## Best practices

- Subclass the dialect's statement (`SqlLiteJoinStatement`, `MySqlInSetStatement`) when the dialect has one.
- Quote through `this.Quoter` and alias-prefix through `_columnWrap()`; never write backticks.
- In a `clone(parent)` of your own, take `this.copy()` and point every builder reference at `parent ?? <current>`.
- Keep `build()` free of side effects on the owning builder, unless you are writing a lazy statement and the compiler expects it.

## Patterns and antipatterns

```ts
// Don't: the clone has no Quoter (DI never ran on it) and keeps pointing at the old builder
public clone(): IQueryStatement {
  return new SqlEndsWithStatement(this._column, this._suffix, this._builder);
}

// Do: copy every field, and rebind to the builder clone() is handed
public clone(parent?: QueryBuilder | SelectQueryBuilder | WhereBuilder<any>): IQueryStatement {
  const copy = this.copy();
  copy._builder = (parent as WhereBuilder<unknown>) ?? this._builder;
  return copy;
}
```

```ts
// Don't: a new statement starts as AND, so this orWhereEndsWith() narrows the query instead of widening it
this.Statements.push(statement);

// Do: set the connector before you push it
statement.Boolean = WhereBoolean.OR;
this.Statements.push(statement);
```

## Examples

### Add `whereEndsWith()` to every select builder

`whereStartsWith()` ships with the core. A suffix search does not: this adds it as a new statement token, with `LIKE` metacharacters escaped, so `whereEndsWith('Email', '@acme_eu.com')` does not also match `@acmeXeu.com`.

```ts sample
import { DI, NewInstance, Autoinject } from '@spinajs/di';
import {
  escapeLikeValue,
  IdentifierQuoter,
  IQueryStatement,
  IQueryStatementResult,
  LIKE_ESCAPE_CHARACTER,
  QueryBuilder,
  QueryStatement,
  SelectQueryBuilder,
  WhereBuilder,
} from '@spinajs/orm';
import { _columnWrap } from '@spinajs/orm-sql';

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /** Rows whose `column` ends with `suffix`, compared literally. */
    whereEndsWith(column: string, suffix: string): this;
  }
}

/** Token: what the builder method resolves. A dialect may register its own class for it. */
@NewInstance()
export abstract class EndsWithStatement extends QueryStatement {
  constructor(protected _column: string, protected _suffix: string, protected _builder: WhereBuilder<unknown>) {
    super();
  }
}

@NewInstance()
export class SqlEndsWithStatement extends EndsWithStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const column = _columnWrap(this.Quoter, this._column, this._builder.TableAlias);

    return {
      Statements: [`${column} LIKE ? ESCAPE '${LIKE_ESCAPE_CHARACTER}'`],
      Bindings: [`%${escapeLikeValue(this._suffix)}`],
    };
  }

  public clone(parent?: QueryBuilder | SelectQueryBuilder | WhereBuilder<any>): IQueryStatement {
    const copy = this.copy();
    copy._builder = (parent as WhereBuilder<unknown>) ?? this._builder;
    return copy;
  }
}

// Root registration: driver containers fall back to it, and a driver may still register its own.
DI.register(SqlEndsWithStatement).as(EndsWithStatement);

(SelectQueryBuilder.prototype as unknown as Record<string, unknown>).whereEndsWith = function (this: SelectQueryBuilder, column: string, suffix: string) {
  this.Statements.push(this.Container.resolve(EndsWithStatement, [column, suffix, this]));
  return this;
};
```

Use it:

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    whereEndsWith(column: string, suffix: string): this;
  }
}

@Connection('default')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Email: string;
}

export async function usersOfDomain(domain: string): Promise<User[]> {
  return await User.where('Email', '!=', '').whereEndsWith('Email', `@${domain}`);
}
```

### Update every row on purpose

An update without a condition is refused at compile time. Say so explicitly with `where(true)`.

```ts sample
import { OrmDriver } from '@spinajs/orm';

export async function expireAllSessions(driver: OrmDriver): Promise<void> {
  // UPDATE `sessions` SET `Expired` = ? WHERE 1 = 1
  await driver.update().in('sessions').update({ Expired: 1 }).where(true);
}
```

### Compare only the date part of a timestamp

```ts sample
import { Connection, ICompilerOutput, Model, ModelBase, Primary, Wrapper } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('sqlite')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CreatedAt: DateTime;
}

export function ordersPlacedOn(day: string): ICompilerOutput {
  // SQLite: SELECT * FROM `orders` WHERE DATE(`CreatedAt`) = ?
  return Order.where(Wrapper.Date('CreatedAt'), '=', day).toDB() as ICompilerOutput;
}
```

## Related

- [Query compilers](02-query-compilers.md): how built statements are joined into a query.
- [Identifier and literal quoting](04-identifier-and-literal-quoting.md): the `Quoter` every statement uses.
- [Injecting your own builders](09-injecting-your-own-builders.md): why `clone()` matters for builder subclasses too.
- [Scopes and builder extensions](../orm/16-scopes-and-builder-extensions.md): prototype extensions, the way to expose a new statement.
- [Query builder](../orm/05-query-builder.md): the builder methods that create these statements.
