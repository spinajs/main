# Value converters and default values

`SqlDriver` binds four value converters that translate between JavaScript values and SQL column values: datetimes, `TIME` durations, booleans and `SET` lists. This package also ships `SqlDefaultValueBuilder`, the MySQL spelling of column defaults in `CREATE TABLE`. Replace any of them per connection when your engine stores values differently.

## How it works

1. **Registration.** `SqlDriver.resolve()` registers `SqlDatetimeValueConverter` (MySQL text) as `DatetimeValueConverter`, `SqlTimeValueConverter` as `TimeValueConverter`, `SqlBooleanValueConverter` as `BooleanValueConverter` and `SqlSetConverter` as `SetValueConverter` in the driver's container. Every driver then registers its own `DatetimeValueConverter`: MSSQL takes `IsoDatetimeValueConverter`, SQLite and PostgreSQL a subclass of it, and MySQL `MySqlDatetimeValueConverter`, which writes the wall clock of the session zone.
2. **Column binding.** Model decorators (`@DateTime()`, `@Bool()`, `@Set()`) attach the token to the column descriptor. `Orm` also maps value constructor names (`Date`, `DateTime`, `Boolean`, `TimeSpan`, ...) to the tokens in `__orm_db_value_converters__`. The core resolves the token from the model's connection container. See [Converters and hydration](../orm/04-converters-and-hydration.md).
3. **Writes.** `toDB(value, model, column, options)` runs for INSERT and UPDATE payloads. Where values convert the same way, through the column's converter or, without one, the converter registered for the value's constructor name in `__orm_db_value_converters__`.
4. **Reads.** `fromDB(value)` runs during hydration.
5. **Serialization.** `dehydrate()` (and so `toJSON()`) calls `toDB()` with a fifth argument, the dehydrate options. The boolean and datetime converters answer differently for it.
6. **Defaults.** `ColumnQueryBuilder.default()` resolves `DefaultValueBuilder` from the connection container with the column builder; `SqlColumnQueryCompiler` renders what it holds.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `IDehydrateOptions.dateTimeFormat` | `string` | unset | `'iso'`, `'sql'`, `'unix'` | Output format of the datetime converters when a model is dehydrated; unset means `iso`. Passed to `dehydrate()`, not set in config. |

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `DatetimeValueConverter` | luxon `DateTime` / `Date` and SQL datetime | `SqlDatetimeValueConverter`, `IsoDatetimeValueConverter` | Extend `DatetimeValueConverter` from `@spinajs/orm`, register in a driver subclass |
| `TimeValueConverter` | `TimeSpan` and SQL `TIME` | `SqlTimeValueConverter` | Extend `TimeValueConverter` |
| `BooleanValueConverter` | `boolean` and `0` / `1` | `SqlBooleanValueConverter` | Extend `BooleanValueConverter` |
| `SetValueConverter` | `string[]` and a comma-joined string | `SqlSetConverter` | Extend `SetValueConverter` |
| `DefaultValueBuilder<T>` | Column default in DDL: `date()`, `dateTime()`, `value(v)`, `raw(query)` | `SqlDefaultValueBuilder` (MySQL); `SqlLiteDefaultValueBuilder` (SQLite), `PostgresDefaultValueBuilder`, `MsSqlDefaultValueBuilder` | Subclass `SqlDefaultValueBuilder`, register `.as(DefaultValueBuilder)` |

The converter classes are exported from `@spinajs/orm-sql`. To change one, extend it or the token class from `@spinajs/orm`.

### `SqlDatetimeValueConverter`, `IsoDatetimeValueConverter`

| Call | Result |
| --- | --- |
| `toDB(null \| undefined \| '')` | `null`. `PostgresDatetimeValueConverter` keeps `undefined`, so an insert writes `DEFAULT` |
| `toDB(Date \| DateTime \| string \| number)` | `toInstant()` from `@spinajs/orm`: a `DateTime` in UTC; text without an offset is UTC, a number is unix seconds (`0` is the epoch), or milliseconds when the options (the fourth argument, `{ unit }` from `@DateTime()`) say `unit: 'milliseconds'`; unparsable text throws `InvalidArgument` naming the column, and so does a value that is no valid instant (an invalid `DateTime`, an `Invalid Date`, `NaN`, `±Infinity`), in a statement, a `where()` binding and `toJSON()`, and for a raw `executeOnDb` parameter that is a `Date` or `DateTime` (`parameter: …`; a raw number is bound as given, since nothing says it is a datetime); only `null`, `undefined` and `''` give NULL |
| with `dateTimeFormat` | `iso` `2026-10-17T09:30:00.000Z`, `sql` `2026-10-17 09:30:00.000`, `unix` seconds, all UTC |
| from `dehydrate()` (a fifth argument) without `dateTimeFormat`, so `toJSON()` | `iso`, `2026-10-17T09:30:00.000Z` |
| for a numeric column (`int`, `integer`, `float`, `double`, `decimal`, `bigint`, `smallint`, `tinyint`, `mediumint`) | Unix seconds, or whole milliseconds (`Math.floor(dt.toMillis())`) under `unit: 'milliseconds'`. This holds for every decorator that attaches the converter: `@DateTime()`, `@CreatedAt()`, `@UpdatedAt()`, `@SoftDelete()`, `@Archived()`. A dialect whose driver reports other type names overrides the protected `isNumericColumn(column)`: PostgreSQL adds `int2`, `int4`, `int8`, `numeric`, `float4` and `float8`, SQLite compares the declared type in any case |
| for a `DATE` column | the calendar day of the value, `2026-10-17`: a `DateTime` in its own zone, a `Date` in the zone of the process, text and numbers in UTC. On MySQL with a `TimeZone` other than UTC it is the day in that zone. Override the protected `calendarDay(value)` to change it |
| otherwise | `SqlDatetimeValueConverter`: `2026-10-17 09:30:00.000` (UTC); `IsoDatetimeValueConverter`: `2026-10-17T09:30:00.000Z` |
| `fromDB(value)` | `instantFromDb()`: `null` for `null` and `undefined`, and for a value that is not a valid datetime (`''`, unparsable text, an invalid `Date`), which reads as an invalid `DateTime` when the options say `unreadable: 'invalid'`; `Date`, ISO or SQL text, a number or numeric text in the options' unit (seconds by default; `0` is the epoch) to a `DateTime` in UTC. A valid `DateTime`, which only the application can have assigned, is kept with its zone |

The column text comes from one protected method, `write(dt)`, which receives a valid `DateTime` in UTC. `SqlDatetimeValueConverter.write()` returns `yyyy-MM-dd HH:mm:ss.SSS`; `IsoDatetimeValueConverter` overrides only `write()` to return `dt.toISO()`. Override `write()` to change the stored text and keep the null, numeric-column and dehydrate rules.

### `SqlTimeValueConverter`

- `toDB(TimeSpan | string | number)` writes `[-]HH:MM:SS[.fff]`, with hours above 24 allowed (MySQL `TIME` spans `-838:59:59` to `838:59:59`). The three-digit fraction is written only when the span has milliseconds: `00:01:23.456` writes `00:01:23.456`, `00:01:23` writes `00:01:23`. A fraction of a millisecond is dropped. `toJSON()` and `dehydrate()` call the same method, so a serialized time column carries the fraction too. A negative span is the positive text with a minus sign: `-02:30` writes `-02:30:00`. `null` and `undefined` stay `null`; text `TimeSpan.parse()` cannot read throws an `Error`.
- A column without fractional precision rounds the milliseconds to the second: MySQL `TIME` (what `time()` creates on MySQL) stores `00:00:01.600` as `00:00:02`, and so do PostgreSQL and MSSQL `time(0)`. Create the column as `TIME(3)` on MySQL to keep them; PostgreSQL `time`, MSSQL `time` and SQLite text keep them as they are.
- `fromDB('[-]H{1,3}:MM:SS[.ffffff]')` returns a `TimeSpan`; other strings go to `TimeSpan.parse()`, which throws an `Error` for text it cannot read.
- `snapshotValue()` and `snapshotEquals()` compare by total milliseconds, so a `time` column is only reported as changed when its value changed.

### `SqlBooleanValueConverter`

- `toDB(value, model, column, options)` (4 arguments: a write or a where binding) returns `1` / `0`.
- `toDB(value, model, column, options, dehydrateOptions)` (5 arguments, even when the fifth is `undefined`: `dehydrate()`) returns `true` / `false`, matching the `{ type: 'boolean' }` the JSON schema publishes.
- `fromDB()` is `true` for `1`, `1n`, `true` and `'1'`, and `false` for anything else, NULL included.
- With `@Bool({ nullable: true })` (`options.nullable`), `null` and `undefined` stay `null` in both methods and on both `toDB()` paths.

### `SqlSetConverter`

- `toDB(array)` joins with `,`; anything else passes through.
- `fromDB(string)` splits on `,`: the empty text an empty array is stored as gives `[]`. `null` and `undefined` give `null`, an array passes through.

### `SqlDefaultValueBuilder`

| Method | Stored | Rendered by `SqlColumnQueryCompiler` |
| --- | --- | --- |
| `date()` | `Query = RawQuery('(CURRENT_DATE())')` | `DEFAULT (CURRENT_DATE())`, the date in the session zone of the MySQL connection (`TimeZone`, see [MySQL connection](../orm-mysql/01-mysql-driver.md)) |
| `dateTime()` | `Query = RawQuery('CURRENT_TIMESTAMP(3)')` | `DEFAULT CURRENT_TIMESTAMP(3)` (MySQL needs the precision of the `DATETIME(3)` column) |
| `value('x')`, `value(5)` | `Value` | `DEFAULT 'x'` (escaped, trimmed), `DEFAULT 5` |
| `raw(query)` | `Query` | `DEFAULT <query>` |

Each method returns the column builder, so the chain continues.

## Important behaviour

- `SqlDriver` registers the converters for every SQL connection; a dialect that stores a value differently registers its own after `super.resolve()`, as every shipped driver does for datetimes.
- `where()`, `whereIn()` and `where(column, 'between', [from, to])` pass the column's declared converter options to `toDB()`, so a binding for a `@DateTime({ unit: 'milliseconds' })` column is written in milliseconds, and a number bound there is read as milliseconds.
- `SqlBooleanValueConverter` and the datetime converters decide by argument count, not by value: a caller that passes a fifth argument gets a boolean, or an ISO 8601 datetime unless it asks for another `dateTimeFormat`.
- Datetimes are written as instants on every dialect; a `DATE` column holds a calendar day, which reads back as that day at midnight UTC. On MySQL the text is the wall clock of the session zone (`TimeZone`, see [MySQL connection](../orm-mysql/01-mysql-driver.md)), the zone SQL-side `NOW()` also reads, so the two agree; the other drivers run their sessions in UTC (see each driver's connection page).
- `SqlLiteralQuoter.quoteDate()` uses the connection's `DatetimeValueConverter`, so a replaced converter also changes dates inlined into view and event bodies.
- Raw bindings use it too: `SqlDriver.toDriverParams()` converts a `Date` or `DateTime` passed to `RawQuery.create()` or straight to `executeOnDb()`, so raw SQL compares with model-written values.
- `SqlDriver` does not register `DefaultValueBuilder`; every driver registers its own (MSSQL: `MsSqlDefaultValueBuilder`, `SYSDATETIMEOFFSET()`).

## Best practices

- Keep `toDB(null)` returning `null` in your converter; the shipped converters rely on it for nullable columns.
- Implement `snapshotValue()` and `snapshotEquals()` when `fromDB()` returns a mutable object the ORM does not own, as `SqlTimeValueConverter` does.
- Register converter overrides in a driver subclass, not in the root container, so other connections keep theirs.

## Patterns and antipatterns

```ts
// Don't: returning a boolean for every call writes `true` into an integer column on MySQL
public toDB(value: unknown) {
  return !!value;
}

// Do: keep the write path numeric
public toDB(value: unknown) {
  return value ? 1 : 0;
}
```

## Examples

### Default a column to the current timestamp

```ts sample
import { OrmDriver } from '@spinajs/orm';

export async function createAuditTable(driver: OrmDriver): Promise<void> {
  await driver.schema().createTable('audit_log', (table) => {
    table.increments('Id');
    table.string('Action', 64).notNull();
    table.dateTime('CreatedAt').notNull().default().dateTime();
  });
}
```

## Related

- [Converters and hydration](../orm/04-converters-and-hydration.md): how the core picks and calls converters.
- [Schema builder](../orm/09-schema-builder.md): `default()` and the column types.
- [Identifier and literal quoting](04-identifier-and-literal-quoting.md): `quoteDate()` and the datetime converter.
- [`SqlDriver`](01-sql-driver.md): where these are registered.
