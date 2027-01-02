# Queries and inserts

The SQL a select, insert or upsert compiles to on a PostgreSQL connection, and how inserted keys come back. The driver replaces the MySQL spellings of the shared `@spinajs/orm-sql` layer with PostgreSQL ones and keeps the shared compilers where their SQL is already valid.

## How it works

1. **Build.** A query builder (`driver.select()`, `Model.insert()`, ...) resolves its compiler from the driver's container, for example `InsertQueryCompiler`, which on this driver is `PostgresInsertQueryCompiler`.
2. **Compile.** `builder.toDB()` produces SQL with `?` placeholders and a bindings array. Identifiers are quoted by `DoubleQuoteIdentifierQuoter`; see [Quoting and parameters](05-quoting-and-parameters.md).
3. **Send.** `PostgresOrmDriver.executeOnDb()` rewrites `?` to `$1..$n` and runs the statement; see [Connection](01-connection-and-pooling.md#how-it-works).
4. **Read keys.** For an insert, `executeOnDb()` returns `{ RowsAffected, LastInsertId: 0, Returning: rows }`. The model layer passes it to `PostgresServerResponseMapper.read(data, pkNames)` and assigns primary keys from the `RETURNING` rows.

### Select

| Builder call | SQL on PostgreSQL |
| --- | --- |
| `select('*').from('users').where('id', 1)` | `SELECT * FROM "users" WHERE "id" = ?` |
| `.take(10).skip(20)` | `... LIMIT ? OFFSET ?` (bindings `[10, 20]`) |
| `.skip(20)` | `... OFFSET ?`, no `LIMIT` (`PostgresLimitQueryCompiler`) |
| `.take(10)` | `... LIMIT ?` |
| `whereExist('Owner', cb)` | `EXISTS ( SELECT * FROM "account" as "account_exists" WHERE ... )` |
| `withRecursive('Parent_Id', 'Id')` | `WITH RECURSIVE recursive_cte("Id","Parent_Id") AS (...)` (shared `SqlWithRecursiveCompiler`) |
| `whereIn('id', ids)`, up to 1000 values | `"id" IN (?,?,...)`, one binding per value |
| `whereIn('id', ids)`, more than 1000 strings or numbers | `"id" = ANY(?)`, the list bound as one array (`PostgresInStatement`) |
| `whereNotIn('id', ids)`, more than 1000 strings or numbers | `"id" <> ALL(?)` |
| `where('expires_at', '<=', driver.clock().now())` | `"expires_at" <= CURRENT_TIMESTAMP`, no binding (`PostgresClockQueryCompiler`) |
| `where('created_at', '<', driver.clock().ago(5, 'minute'))` | `"created_at" < (CURRENT_TIMESTAMP - make_interval(mins => 5))` |
| `.forUpdate()` / `.forShare()` | `... FOR UPDATE` / `... FOR SHARE`; see [Locks](08-row-security-session-settings-and-locks.md#locks) |
| `where(Wrapper.Text('Id'), '=', '2')` | `CAST("Id" AS TEXT) = ?` (shared `SqlTextWrapper`) |
| `where(Wrapper.Number('Value'), '>', 9)` | `CASE WHEN "Value" ~ '<numeric text>' THEN CAST("Value" AS NUMERIC) END > ?` (`PostgresNumberWrapper`) |

`whereColumn()`, `outer()`, `whereNot()`, `selectCondition()`, `where(true)` / `where(false)` and the other shared statements compile as described in [Statements](../orm-sql/03-statements.md); with this driver's quoter their identifiers are double-quoted.

### Insert

`PostgresInsertQueryCompiler.compile()` builds `INSERT INTO <table> (<columns>) VALUES <rows> [ON CONFLICT DO NOTHING] [ON CONFLICT ... DO UPDATE ...] [RETURNING ...]`:

| Builder call | SQL on PostgreSQL |
| --- | --- |
| `into('users').values({ id: 1, email })` | `INSERT INTO "users" ("id","email") VALUES (?,?)` |
| auto-increment primary key not supplied by a row (other rows supply it) | `DEFAULT` in that row's tuple |
| a column value `undefined` | `DEFAULT` |
| `.orIgnore()` | `... VALUES (...) ON CONFLICT DO NOTHING` |
| `.returning(['id'])` | `... RETURNING "id"` |
| `.returning(['*'])` | `... RETURNING *` |
| `.onDuplicate('id').update(['email'])` | `... ON CONFLICT ("id") DO UPDATE SET "email" = EXCLUDED."email" RETURNING *` |
| `.onDuplicate('id').whenSame('owner_id').update(['email'])` | `... DO UPDATE SET "email" = CASE WHEN "users"."owner_id" = EXCLUDED."owner_id" THEN EXCLUDED."email" ELSE "users"."email" END RETURNING *`; see [Guarded upserts](../orm/29-insert-update-and-delete.md#guarded-upserts) |
| `.onDuplicate('id').update([])` (or `insert(InsertBehaviour.InsertOrUpdate)` of a model with only key columns) | `... ON CONFLICT ("id") DO NOTHING RETURNING *`: a conflicting row is kept as it is and returns no row |

`ON CONFLICT DO NOTHING` and the plain-insert `RETURNING` are skipped when an upsert clause is present, because the upsert compiler emits its own conflict handling and `RETURNING`.

#### Large inserts

PostgreSQL's Bind message counts parameters in an Int16, so the driver's `MaxBindings` is `65535` and `MaxInsertRows` is unlimited. A multi-row insert whose bindings exceed the limit is sent as several `INSERT` statements, each within it: 40 000 rows of two columns take two statements. When one statement fails, the rows of every statement roll back. `Model.insert(models)` assigns the keys of every model across all statements. The split is `InsertQueryBuilder.splitByDriverLimits()` in `@spinajs/orm`; see [Insert, update and delete](../orm/29-insert-update-and-delete.md).

#### Datetime values

The driver registers `PostgresDatetimeValueConverter`, an `IsoDatetimeValueConverter`, as `DatetimeValueConverter`. A `Date` or luxon `DateTime` written to a `dateTime` / `timestamp` column, bound in a `where()`, or passed as a raw binding to `executeOnDb()` is sent as ISO 8601 in UTC with `Z` (`2026-10-19T12:00:00.123Z`). PostgreSQL reads that text as the exact instant, whatever the zone of the Node process. A model property declared `@DateTime()` reads back as a luxon `DateTime` in the `UTC` zone. A value for a `date` column is written as its calendar day in its own zone (`2026-10-15`), as on every dialect. One exception: an unset (`undefined`) value stays unset, so the insert writes `DEFAULT`.

A numeric column (`int2`, `int4`, `int8`, `numeric`, `float4`, `float8`) takes Unix seconds instead, or milliseconds under `@DateTime({ unit: 'milliseconds' })`. `pg` returns `int8` and `numeric` values as text; the converter reads that text as a number in the same unit. See [Value converters and default values](../orm-sql/05-value-converters-and-defaults.md).

### Upsert

`SqlOnConflictQueryCompiler.compile()` from `@spinajs/orm-sql`, which SQLite uses too:

1. Throws `OrmException('no unique or primary key columns defined in table <table>')` when the conflict target is empty.
2. Joins the quoted conflict columns into `ON CONFLICT (<cols>)`.
3. Renders each string column to update as `"col" = EXCLUDED."col"`, which applies each conflicting row's own value in a multi-row upsert, with no extra bindings. A `RawQuery` entry is copied as is, with its bindings.
4. Appends `RETURNING *` or `RETURNING "<col>",...` from the builder's returning list.

When `onDuplicate()` is called without columns on a model query, the conflict target comes from the model's columns flagged unique. `tableInfo()` flags a primary key column as unique, so a table whose only constraint is its primary key upserts on that key.

### Table references

`PostgresTableAliasCompiler` writes a table as `"table"` or `"table" as "alias"`, with no database prefix. A PostgreSQL connection is bound to one database, and the prefix position names a schema, so unqualified names resolve through `search_path`.

`.database(name)` (and the schema argument of `insert().into(table, schema)`) is refused with `NotSupported` when `name` is not the connection's own `Database`, in a select, an insert, an update, a delete and a sub-select alike, when the statement compiles. The schema builders are refused the same way: `dropTable(name, schema)`, `dropView(name, schema)`, and a `.database()` set in a `createTable`, `alterTable` or `createView` callback or on `truncate()`. `tableExists(name, schema)` keeps reading the named schema. Two PostgreSQL connections that share a `SharedServer` must name the same `Database`; a unit of work across two databases is refused. A model query names the connection's own `Database` and compiles unqualified. The schema of a connection is chosen with `Options.Schema`, which sets `search_path` on each client.

```ts
driver.select().from('invoice').database('archive'); // NotSupported when it compiles
```

`PostgresJoinStatement` replaces the shared `SqlJoinStatement`. A join from a `joinTable` or a model qualifies the joined table with `Options.Schema` when it is one name (`LEFT JOIN "app"."addresses" as "addresses"`), and otherwise, also with a list of schemas, writes it bare (`LEFT JOIN "addresses" as "addresses"`). It never uses `Options.Database`, which PostgreSQL would read as a schema.

### Response types

`pg` returns some types as strings because they can exceed `2^53`. `PostgresOrmDriver.ResponseSchemaTypes` declares this, so JSON Schemas built for responses say `string`:

| Column type | Value read back | `ResponseSchemaTypes` entry |
| --- | --- | --- |
| `NUMERIC`, `DECIMAL` | string, e.g. `'12.50'` | `decimal: { type: 'string' }`, `numeric: { type: 'string' }` |
| `BIGINT`, `COUNT(*)` in a raw select | string, e.g. `'42'` | `bigint: { type: 'string' }` |
| `INTEGER`, `SMALLINT`, `REAL`, `DOUBLE PRECISION` | number | |
| `BOOLEAN` | boolean | |
| `JSONB` | parsed value; `JsonValueConverter` keeps a JSON string value a string unless it is JSON text itself (`"123"` reads as `123`) | |
| `TIMESTAMPTZ`, `TIMESTAMP`, `DATE` | `Date` (`TIMESTAMP` read as UTC, `DATE` at UTC midnight) | `timestamptz: { type: 'string', format: 'date-time' }` |
| `BYTEA` | `Buffer` | |

On the request side these stay numbers; only response schemas change. `selectCount()` and `Model.count()` convert the count and resolve with a `number`.

### Query plans

`driver.explain(sql, bindings)` runs `EXPLAIN (FORMAT JSON)` on one `SELECT` or `WITH` statement and returns a `QueryPlan` built by `normalizePostgresPlan`. The bindings stay statement parameters, the statement itself never runs (no `ANALYZE`), and the EXPLAIN uses a pool connection of its own, outside the transaction in scope. The slow-query capture calls it; see [Plans: postgres](../orm/13-observability-and-resilience.md#plans-postgres).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Insert compiler | `InsertQueryCompiler`, `@NewInstance()`, resolved per insert with `[container, builder]` | `PostgresInsertQueryCompiler` | `SqlInsertQueryCompiler` (MySQL spelling) | Subclass; override `into()`, `ignore()`, `returning()`, `autoIncrementPlaceholder()` or `compile()`. See [Customizing dialect compilers](07-customizing-dialect-compilers.md#postgresinsertquerycompiler). |
| Upsert compiler | `OnDuplicateQueryCompiler`, `@NewInstance()`, resolved by the insert compiler with `[duplicateBuilder]` | `SqlOnConflictQueryCompiler` (`@spinajs/orm-sql`) | `SqlOnDuplicateQueryCompiler` (MySQL spelling) | Subclass and override `compile()`. |
| Limit compiler | `LimitQueryCompiler`, `@NewInstance()`, resolved per select with `[builder]` | `PostgresLimitQueryCompiler` | `SqlLimitQueryCompiler` (an offset without a limit is not valid here) | Subclass and override `compile()` or `offsetWithoutLimit()`. |
| Table reference compiler | `TableAliasCompiler`, `@NewInstance()`, resolved by every compiler that writes a table name | `PostgresTableAliasCompiler` | `SqlTableAliasCompiler` (database prefix) | Implement `compile(builder, tbl?)`. |
| Insert response mapper | `ServerResponseMapper`, registered as a class in the driver container, resolved by the model layer after an insert | `PostgresServerResponseMapper` | | Subclass and override `read(data, pkNames?)`; register in a driver subclass. |
| Response type overrides | `ResponseSchemaTypes`, public readonly field of the driver | `decimal`, `numeric`, `bigint` → `string`; `timestamptz` → `string` in `date-time` format | | Redeclare the field in a driver subclass. |
| Join statement | `JoinStatement`, `@NewInstance()`, resolved per join | `PostgresJoinStatement` (schema or no prefix) | `SqlJoinStatement` (database prefix) | Subclass and override `tableQualifier(driver, executing?)`; `executing` is the connection the statement runs on, when it is known. |
| Date wrappers | `DateWrapper` (registered by `SqlDriver`), `DateTimeWrapper` | `SqlDateWrapper` (`DATE(col)`), `PostgresDateTimeWrapper` (`CAST(col AS TIMESTAMP)`) | `SqlDateTimeWrapper` (`DATETIME(col)`) | Subclass, implement `wrap()`, register in a driver subclass. See the [example](#compare-with-a-time-zone-aware-datetime-wrapper). |
| Text wrapper | `TextWrapper` (registered by `SqlDriver`) | `SqlTextWrapper` (`CAST(col AS TEXT)`) | | Subclass and override `textType()`. |
| Number wrapper | `NumberWrapper` | `PostgresNumberWrapper` (casts numeric text only) | `SqlNumberWrapper` (`CAST(col AS DECIMAL(38,10))`) | Subclass and override `cast(column)`. |
| `IN` list statement | `InStatement`, `@NewInstance()`, resolved per `whereIn()` | `PostgresInStatement` | `SqlInStatement` (always `IN (?,...)`) | Subclass; override `listExpression(column)`, `listBinding(values)` or the `listThreshold` field (`1000`). |
| Database clock | `ClockQueryCompiler`, the SQL of `driver.clock()` | `PostgresClockQueryCompiler` (`now()`: `CURRENT_TIMESTAMP`; `epochMillis()`: a select of `clock_timestamp()` in milliseconds, which moves inside a transaction) | | Subclass and override `now()`, `ago()` or `epochMillis()`, e.g. `clock_timestamp()` for the wall clock instead of the transaction start; register it `.as(ClockQueryCompiler)` in `resolve()`. Column defaults (`default().dateTime()`) do not use the clock and keep `CURRENT_TIMESTAMP`. |
| Cast, substring and comparison fragments | `SqlExpressions` | `PostgresSqlExpressions`: `castText()` and `datetimeText()` as `CAST(x AS TEXT)`, `contains()` as `strpos()`, `equalsExactly()` as `=`, `readableDatetime()` with `isfinite()`, `concat()` as `\|\|`, `rowLock()` as `FOR UPDATE` / `FOR SHARE` | | Extend it, register `.as(SqlExpressions)`. The full table is in [SQL helpers](../orm/17-sql-helpers.md#dialect-expressions). |
| Datetime converter | `DatetimeValueConverter`, resolved per value | `PostgresDatetimeValueConverter` (extends `IsoDatetimeValueConverter` from `@spinajs/orm-sql`) | `SqlDatetimeValueConverter` (`yyyy-MM-dd HH:mm:ss.SSS`) | See [Value converters and default values](../orm-sql/05-value-converters-and-defaults.md). |

### `PostgresServerResponseMapper`: custom implementation

`read(data, pkNames?)` turns what `executeOnDb()` returned for an insert into `DbServerResponse { RowsAffected, LastInsertId, Returning }`:

- An array (rows of an upsert's `RETURNING`): `RowsAffected` is the row count, `Returning` the rows, and `LastInsertId` the single primary key of the last row when it is a number, else `0`.
- An object from `executeOnDb()`: its `RowsAffected` and `LastInsertId`, and `Returning` when it is an array, else `[]`.

Replace it when your code reads `LastInsertId` and your keys are `BIGINT`, which `pg` returns as strings. Register the subclass after `super.resolve()` in a driver subclass.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { DbServerResponse, ServerResponseMapper } from '@spinajs/orm';
import { PostgresOrmDriver, PostgresServerResponseMapper } from '@spinajs/orm-postgres';

/** Reports BIGINT identity keys ('9007199254740993' arrives as a string) as LastInsertId. */
export class BigintKeyResponseMapper extends PostgresServerResponseMapper {
  public read(data: any, pkNames?: string[]): DbServerResponse {
    const response = super.read(data, pkNames);
    const last = response.Returning[response.Returning.length - 1];
    const key = pkNames?.length === 1 && last ? last[pkNames[0]] : undefined;

    if (response.LastInsertId === 0 && typeof key === 'string' && /^\d+$/.test(key)) {
      const asNumber = Number(key);
      // keys above 2^53 cannot be represented; leave them at 0 rather than round them
      if (Number.isSafeInteger(asNumber)) {
        response.LastInsertId = asNumber;
      }
    }

    return response;
  }
}

@Injectable('orm-driver-postgres')
@NewInstance()
export class BigintKeysPostgresDriver extends PostgresOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(BigintKeyResponseMapper).as(ServerResponseMapper);
  }
}
```

## Important behaviour

- `supportedFeatures()` returns `{ events: false, insertReturning: true, concurrentTransactions: true, nativeJson: true, streaming, upsertGuard: true, upsertConflict: 'target', sessionSettings: true, tableIndexes: true, tableForeignKeys: true, millisecondDateTimes: true }` (`streaming` is `true` on a `pg` pool), and `MaxBindings` is `65535`. The model layer therefore asks for the primary key with `RETURNING` on every insert of a model with an `auto` key, and reads keys from the returned rows, one per inserted row, in order.
- `LastInsertId` is always `0` for a plain insert: PostgreSQL has no `LAST_INSERT_ID()`. Read keys from `Returning`, or let the model layer assign them.
- A `BIGINT` primary key read back from `RETURNING` is a string, and the model receives it as a string.
- A multi-row insert where only some rows supply an auto-increment key keeps the column and writes `DEFAULT` for the rows that do not. The identity column is `GENERATED BY DEFAULT`, so both are accepted.
- `orIgnore()` without a conflict target skips a row that violates any unique constraint, primary key included.
- `orReplace()` and `InsertBehaviour.InsertOrReplace` have no PostgreSQL form: they throw `NotSupported` when the statement compiles. Use `onDuplicate().update([...])` or `InsertBehaviour.InsertOrUpdate`.
- `onDuplicate().update([...])` takes column names, `RawQuery` entries, or both. A `RawQuery` entry is copied into `DO UPDATE SET` verbatim; quote identifiers yourself.
- A `RawQuery` in the column list of an insert is written as it is; quote its identifiers yourself.
- A join from a table name or model qualifies the joined table with `Options.Schema` when it is one name, and leaves it unqualified otherwise. The `FROM` table is always unqualified and resolves through `search_path`, which every pooled client sets to the same schema. A join built from a raw query (`options.query`) is not prefixed.
- `Wrapper.DateTime()` renders `CAST("col" AS TIMESTAMP)`. `Wrapper.Date()` renders `DATE("col")`, which PostgreSQL accepts as a cast.
- `Wrapper.Text(col)` renders `CAST("col" AS TEXT)`. PostgreSQL refuses to compare an integer column with a text value; the cast makes `where(Wrapper.Text('Id'), '=', '2')` and `whereIn(Wrapper.Text('Id'), ['1', '3'])` valid. A list of more than 1000 values is still bound as one array.
- `Wrapper.Number(col)` casts the text of the column to `NUMERIC` when it is a decimal number, also with an exponent of up to three digits or with spaces around it. Any other text gives `NULL` and matches no comparison, because a plain cast would fail the whole statement. The column must be of a text type. Text of more than 131072 digits overflows `NUMERIC` and still fails the statement.
- `driver.clock().now()` is `CURRENT_TIMESTAMP`: the start of the current transaction, read from the server clock in UTC. Use `driver.clock().now().Query` inside raw SQL.
- The ISO text the datetime converter writes into a `timestamp` (without time zone) column is stored as its UTC wall clock, and the pool reads it back as UTC. Compare and cast such columns knowing they hold UTC.
- `IN SET` conditions (`whereInSet`) use the shared, portable `LIKE` statement, matching the comma-joined `TEXT` that `SET` columns are stored as.
- `whereStartsWith(col, prefix)` uses the shared `SqlStartsWithStatement`: `"col" LIKE ? ESCAPE '~'`, the prefix's `%`, `_` and `~` escaped. PostgreSQL's `LIKE` compares case-sensitively under every deterministic collation.
- A failed statement with SQLSTATE `23505` throws `UniqueViolation` (extends `ResourceDuplicated`) with the pg error's `table` and `constraint` and the key columns from its `detail`. Any other class `23` SQLSTATE throws `ConstraintViolation`: `23502` is `not_null`, `23503` `foreign_key`, `23514` `check`, the rest `other`. Class `22` (a value the column cannot take) throws `DataException`. Every other error stays `OrmException`. The pg error is `inner` in all four; see [Errors](01-connection-and-pooling.md#errors).
- `whereIn()` with more than 1000 strings or numbers emits `"col" = ANY(?)` (`"col" <> ALL(?)` for `whereNotIn()`) and binds the list as one array parameter; PostgreSQL infers its element type from the column.

## Best practices

- Convert raw `COUNT(*)`, `BIGINT` and `NUMERIC` results explicitly (`Number(total)`, a decimal library) at the edge of your code.
- Upsert with an explicit conflict target (`onDuplicate('email')`) that matches a unique index; PostgreSQL requires the target to match one.
- Prefer `orIgnore()` to `onDuplicate().update([])` for "insert if absent": it needs no conflict target.
- Read a `BIGINT` past 2^53 as text or with `@Int64()`; `Number()` rounds it.
- Use `returning(['*'])` on a plain insert to read server-side defaults (`created_at DEFAULT now()`) without a second query.

## Patterns and antipatterns

```ts
// Don't: LastInsertId is always 0 on PostgreSQL
const res = await driver.insert().into('orders').values({ total: 10 });
const id = res.LastInsertId;

// Do: ask for the key and read it from the returned rows
const created = (await driver.insert().into('orders').values({ total: 10 }).returning(['id'])) as IInsertResult;
const id = created.Returning[0].id;
```

```ts
// Don't: MySQL's VALUES() reference is not PostgreSQL
.onDuplicate('sku').update([RawQuery.create('"stock" = VALUES("stock")')])

// Do: the row that failed to insert is EXCLUDED
.onDuplicate('sku').update([RawQuery.create('"stock" = "products"."stock" + EXCLUDED."stock"')])
```

## Examples

### Add delivered stock to existing products in one statement

```ts sample
import { DI } from '@spinajs/di';
import { Orm, RawQuery } from '@spinajs/orm';

export async function receiveDelivery(lines: Array<{ sku: string; stock: number }>): Promise<void> {
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;

  // INSERT INTO "products" ("sku","stock") VALUES (?,?),(?,?)
  //   ON CONFLICT ("sku") DO UPDATE SET "stock" = "products"."stock" + EXCLUDED."stock" RETURNING *
  await driver
    .insert()
    .into('products')
    .values(lines)
    .onDuplicate('sku')
    .update([RawQuery.create('"stock" = "products"."stock" + EXCLUDED."stock"')]);
}
```

### Insert a row and read its server-side defaults

```ts sample
import { DI } from '@spinajs/di';
import { IInsertResult, Orm } from '@spinajs/orm';

export async function openTicket(subject: string): Promise<{ id: number; created_at: Date }> {
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;

  // INSERT INTO "tickets" ("subject") VALUES (?) RETURNING "id","created_at"
  const result = (await driver.insert().into('tickets').values({ subject }).returning(['id', 'created_at'])) as IInsertResult;
  return result.Returning[0];
}
```

### Count expired sessions by the database clock

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function countExpiredSessions(): Promise<number> {
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;

  // SELECT COUNT(*) ... WHERE "expires_at" <= CURRENT_TIMESTAMP: the server's clock, not the app server's
  return driver.select().from('sessions').where('expires_at', '<=', driver.clock().now()).selectCount();
}
```

### Compare with a time zone aware datetime wrapper

`Wrapper.DateTime()` resolves `DateTimeWrapper` from the connection's container. The driver registers `PostgresDateTimeWrapper`, which casts to `TIMESTAMP`. Register a subclass to cast to `TIMESTAMPTZ` instead.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { DateTimeWrapper } from '@spinajs/orm';
import { PostgresDateTimeWrapper, PostgresOrmDriver } from '@spinajs/orm-postgres';

@NewInstance()
export class TimestampTzWrapper extends PostgresDateTimeWrapper {
  public wrap(): string {
    const column = this._tableAlias ? `${this.Quoter.quote(this._tableAlias)}.${this.Quoter.quote(this._value as string)}` : this.Quoter.quote(this._value as string);
    return `CAST(${column} AS TIMESTAMPTZ)`;
  }
}

@Injectable('orm-driver-postgres')
@NewInstance()
export class TimestampTzPostgresDriver extends PostgresOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(TimestampTzWrapper).as(DateTimeWrapper);
  }
}
```

## Related

- [Query builder](../orm/05-query-builder.md): the builder API these SQL spellings come from.
- [Query compilers](../orm-sql/02-query-compilers.md): the shared compilers this driver extends or claims.
- [Statements](../orm-sql/03-statements.md): `SqlJoinStatement`, the date wrappers and the other statements this driver inherits or extends.
- [JSON Schema](../orm/11-json-schema.md): where `ResponseSchemaTypes` is read.
- [Customizing dialect compilers](07-customizing-dialect-compilers.md): replace any compiler on this page.
