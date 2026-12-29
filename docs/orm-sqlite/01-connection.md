# Connection

`SqliteOrmDriver` is the connection class behind every `db.Connections` entry with `Driver: 'orm-driver-sqlite'`. It opens the database file, sends each compiled statement to the right `sqlite3` handle, shapes the result per `QueryContext`, and reflects tables for model metadata. Subclass it to change how a connection opens, sends or reports.

## How it works

1. **Registration.** `@Injectable('orm-driver-sqlite')` and `@NewInstance()` on `SqliteOrmDriver` register it in the root container when `@spinajs/orm-sqlite` is imported. Each connection gets its own instance.
2. **Construction.** `Orm.createConnections()` resolves `orm-driver-sqlite` with the connection entry. `OrmDriver`'s constructor merges the entry into `Options`.
3. **`resolve()`.** `OrmDriver.resolve()` creates the `orm-driver-<Name>` logger and the driver's child container `this.Container`. `SqlDriver.resolve()` registers the shared `Sql*` classes. `SqliteOrmDriver.resolve()` then registers the SQLite classes listed in [Extending the driver](07-extending-the-driver.md#what-sqliteormdriverresolve-registers).
4. **`connect()`.**
   1. Expands `Options.Filename` with `format({}, ...)` from `@spinajs/configuration`, so the path may hold configuration placeholders.
   2. Closes the writer handle left by an earlier `connect()` (a health-check reconnect), then opens the writer handle, `new sqlite3.Database(filename)`, read-write and create.
      The writer runs in `serialize()` mode: one statement at a time, in the order they were sent.
   3. On an open error it drops the handle without closing it and rejects with the `sqlite3` error (`SQLITE_CANTOPEN` for a missing directory or an unreadable file).
   4. With `ForeignKeys: true`, runs `PRAGMA foreign_keys = ON` on the new handle and reads it back. When the pragma fails, or reads anything but `1` (a SQLite build without foreign-key support ignores it silently), it closes the handle and rejects; the second case rejects with `OrmException('ForeignKeys is set, but this sqlite build does not enforce foreign keys')`.
   5. Publishes the handle as `Db`. Statements reach the writer only from here on, so none runs before the pragma.
   6. Reads `PRAGMA journal_mode` once. Read handles on a WAL file make `stream()` use a cursor; see [Streams](02-read-pool.md#streams). The driver never changes the mode.
   7. `openReadPool()` opens the read-only handles. See [Read handle pool](02-read-pool.md).
   8. Logs a `warn` on `orm-driver-<Name>` when `Database` is set, is not `main` (any case) and at least one read handle opened; the message names the connection, the database and `Pool.Max: 1`.
   9. Sets `State` to `ConnectionState.Connected`.
5. **Execute.** `SqlDriver.execute()` compiles the builder and calls `executeOnDb(stmt, params, queryContext)`. `executeOnDb()` holds a writer-handle statement issued from outside an open transaction until it ends (see [Transactions](03-transactions.md#important-behaviour)), then `runStatement()` converts the bindings with `SqlDriver.toDriverParams()` (see [Schema and DDL](04-schema-and-ddl.md#value-conversion)), picks a handle with `handleFor(queryContext)` and calls the `sqlite3` method listed in [Result shapes](#result-shapes). `SQLITE_BUSY` outside a transaction is retried, see [Errors](#errors).
6. **`disconnect()`.** Stops the health check, sets `State` to `Disconnected`, closes every read handle, then closes the writer. A close error rejects.

`executeOnDb()` throws `Error('cannot execute sqlite statement, no db connection avaible')` when called before `connect()` or after `disconnect()`, and while a reconnect runs: from closing the old writer until the new one is published.

### Result shapes

| `QueryContext` | `sqlite3` call | Resolves with |
| --- | --- | --- |
| `Select` | `all()` | the row array |
| `Insert` | `run()` | `{ RowsAffected: changes, LastInsertId: lastID, Returning: [] }`; `LastInsertId: 0` when `changes` is `0` |
| `InsertReturning` | `all()` | `{ RowsAffected: rows.length, LastInsertId: 0, Returning: rows }` |
| `Upsert` | `all()` | the `RETURNING` row array |
| `Update`, `Delete` | `run()` | `{ RowsAffected: changes }` |
| `Schema` without bindings | `exec()`: every statement of the string | `undefined` |
| `Schema` with bindings, `Transaction`, anything else | `run()`: the first statement only | `undefined` |

`SqliteServerResponseMapper` turns the insert shapes into `DbServerResponse`; see [Inserts, upserts and `RETURNING`](05-inserts-and-upserts.md).

### Errors

`runStatement()` rejects a failed statement with the error `mapSqliteError()` builds:

| Failure | Error | Notes |
| --- | --- | --- |
| Any, `SQLITE_CONSTRAINT` with `UNIQUE constraint failed` or `PRIMARY KEY must be unique` | `UniqueViolation` (extends `ResourceDuplicated`) | The `sqlite3` message is the exception's message and the `sqlite3` error is `inner`. `table` and `columns` come from the message; a unique index on expressions sets `constraint` to the index name instead. |
| Any, other `SQLITE_CONSTRAINT` | `ConstraintViolation` (extends `OrmException`) | `kind` is `not_null` (with `table` and `columns`), `check` (with `constraint`), `foreign_key` or `other`. |
| Any, other error | `OrmException('Failed to execute query', ...)` | The `sqlite3` error is in `inner`, the statement in `query` and the array of its values in `bindings`. |

Every `QueryContext` goes through the same mapping, `Schema` and `Transaction` included. `sqlite3` reports no extended result code, so the kind of constraint is read from the message.

`mapSqliteError(err, driverOptions, query, bindings)` is exported. Call it from a driver subclass that sends statements its own way, so its errors map like the built-in ones.

`SQLITE_BUSY` is in `RETRYABLE_ERROR_CODES`. Outside a transaction, a statement that fails with it after `sqlite3`'s own 1000 ms busy timeout runs again without reopening the database (a select may go to the next read handle), up to `Resilience.MaxRetries` times, waiting `Resilience.RetryDelay` doubled per attempt and capped at `Resilience.MaxRetryDelay`. Inside a transaction it fails on the first attempt.

### Table reflection

`Orm.reloadTableInfo()` calls `driver.schema().tableInfo(name, schema?)` for every model on this connection, with the connection's `Database` as `schema`, so a model reflects the table of the database its queries address. The connection's `SqliteCatalogReader` answers it: `tableInfo`, `tableIndexes` and `tableForeignKeys` read through the table-valued pragma functions (`SELECT * FROM pragma_table_info(<table>, <schema>)` and the same for `index_list`, `index_info` and `foreign_key_list`); without a `schema` that argument is `NULL`, which reads the unqualified table. A `schema` that is not attached reads as holding no table: attach it, then call `reloadTableInfo()`. Until that call a model of such a table refuses its writes (`model <Model>: table <table> on connection <connection> was missing when the Orm read it ...`) instead of writing its declared columns only. A connection whose `Database` is attached only after the boot also needs `db.StrictTableCheck: false`, or `Orm.resolve()` fails on the missing table. `schema().tableExists(name, schema)` reads `` `<schema>`.sqlite_master `` by the same rules, and `tableExists(name)` reads the unqualified `sqlite_master` of `main`, whatever the connection's `Database`, where an unqualified `CREATE TABLE` puts the table. `tableInfo` returns `null` when the table does not exist, otherwise one `IColumnDescriptor` per column:

| Field | Source |
| --- | --- |
| `Name`, `Type`, `NativeType` | `PRAGMA table_info`: the declared type, eg. `INTEGER`, `TEXT`, `BOOLEAN` |
| `Nullable` | `notnull = 0` |
| `PrimaryKey` | `pk > 0`; every column of a composite key |
| `AutoIncrement` | the column is the rowid alias: the only key column, and `PRAGMA index_list` has no index of origin `pk`. Every other primary key has one: `INTEGER PRIMARY KEY DESC`, a key of another type, a composite key, and the key of a `WITHOUT ROWID` table. A table-level `PRIMARY KEY (Id)` of an `INTEGER` column is a rowid alias |
| `DefaultValue` | `dflt_value` parsed as postgres's `column_default` is: a quoted literal becomes the string, a number the number, `NULL` or no default `null`, anything else ( `CURRENT_TIMESTAMP`, an expression ) a `RawQuery`. A literal then passes through the value converter registered for the lower-cased type in `__orm_db_value_converters__` when there is one |
| `Unique` | the column is the only column of a unique index (`PRAGMA index_list` / `PRAGMA index_info`); a column of a composite unique index is not `Unique` |
| `UniqueConstraints` | the names of the unique indexes that hold the column and that `ON CONFLICT` can name: `UNIQUE` constraints and `CREATE UNIQUE INDEX` indexes, but not the primary key's, a partial index or one with an expression part. Empty for a `Unique` column in none of them, unset for any other column. A model upsert picks its conflict target from it ([Inserts and upserts](05-inserts-and-upserts.md)) |
| `IsForeignKey`, `ForeignKeyDescription` | `PRAGMA foreign_key_list` (`From`, `Table`, `To`) |
| `Schema` | the `schema` argument, else `Options.Database` |
| `MaxLength` | always `-1` |

## Configuration

Keys under `db.Connections[]`. Keys shared by all drivers are described in [Connections](../orm/01-connections.md#configuration).

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | required | `orm-driver-sqlite`, or the string of a subclass | Selects `SqliteOrmDriver`. |
| `db.Connections[].Name` | `string` | required | | Connection name for `@Connection()` and logs. |
| `db.Connections[].Filename` | `string` | required | file path, `:memory:`, `''` | Database file, expanded with `format()` (`${env:NAME}`, `${cwd}`, ...). `''` is an anonymous temporary database. The parent directory must exist. |
| `db.Connections[].ForeignKeys` | `boolean` | `false` | | Enforces foreign keys on the writer, set before any statement can use it, on every connect and reconnect. See [Schema and DDL](04-schema-and-ddl.md#enforce-foreign-keys-on-every-connection). |
| `db.Connections[].Pool.Max` | `number` | `10` | `>= 1` | Writer plus read-only handles: `Max - 1` read handles. See [Read handle pool](02-read-pool.md). |
| `db.Connections[].Resilience.HealthCheckInterval` | `number` | `30000` | ms, `0` disables | Interval of the health probe. On SQLite the probe reads `PRAGMA schema_version` on the writer handle. |
| `db.Connections[].Resilience.MaxRetries` | `number` | `5` | `>= 0` | Retries of a statement that failed with `SQLITE_BUSY` outside a transaction. |
| `db.Connections[].Resilience.RetryDelay` | `number` | `200` | ms | First wait before a `SQLITE_BUSY` retry; doubles each attempt. |
| `db.Connections[].Resilience.MaxRetryDelay` | `number` | `5000` | ms | Upper bound of that wait. |
| `db.Connections[].Migration.*` | | | | Read by the migration service; see [Migrations](../orm/10-migrations.md). |
| `db.Connections[].AliasSeparator` | `string` | `$` | | Wraps generated table aliases, eg. `` `$users$` ``. |

Ignored by this driver: `Host`, `Port`, `User`, `Password`, `Encoding`, `SSH`, `Options`, `Pool.Min`, `Pool.IdleTimeout`, `Pool.AcquireTimeout`. `Database`, when set, qualifies every model query: model selects, updates, deletes and inserts address `` `<Database>`.`table` ``, so it must be `main` or the name of an attached database. The write capture reads its rows, and an upsert's unique indexes, from the same `` `<Database>`.`table` ``. Model reflection reads the `Database` named on the connection too. It is also copied into reflected `Schema` fields.

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode } from '@spinajs/orm';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'main',
        Connections: [
          {
            Name: 'main',
            Driver: 'orm-driver-sqlite',
            Filename: './data/app.sqlite',
            Pool: { Max: 4 },
            Resilience: { HealthCheckInterval: 30000 },
            Migration: {
              Transaction: { Mode: MigrationTransactionMode.PerMigration },
            },
          },
        ],
      },
    });
  }
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| SQLite driver | `'orm-driver-sqlite'` (and the class itself), new instance per connection, registered by `@Injectable` at import | `SqliteOrmDriver` | none shipped | Subclass with its own `@Injectable('<string>')` and use that string in `Driver`; or `DI.register(MyDriver).as('orm-driver-sqlite')` before `Orm` resolves to swap it for every SQLite connection. |
| Driver container | `driver.Container`, a child of the root container, one per connection | registrations of `SqliteOrmDriver.resolve()` | | Override `resolve()`, call `super.resolve()`, then register. See [Extending the driver](07-extending-the-driver.md). |

Overridable members of `SqliteOrmDriver`:

| Member | Visibility | Default behaviour | Override to |
| --- | --- | --- | --- |
| `connect()` | public | close a previous writer, open writer, set `ForeignKeys`, publish it as `Db`, open read pool, set `Connected` | configure every handle (busy timeout) after `super.connect()`; a statement can reach `Db` before your code runs, so use `ForeignKeys` instead of sending the pragma yourself |
| `disconnect()` | public | close read pool, then writer | flush or checkpoint before `super.disconnect()` |
| `execute(builder)` | public | rebuild the table for an `alterTable()` that modifies columns (see [Schema and DDL](04-schema-and-ddl.md#alter-table-limitations)), else `SqlDriver.execute()` | intercept other builders |
| `executeOnDb(stmt, params, context)` | public | hold an outside writer statement while a transaction is open, then `runStatement()` | add tracing; call `super.executeOnDb()` |
| `runStatement(stmt, params, context)` | protected | retry `SQLITE_BUSY` outside a transaction, convert `Date` bindings, send on `handleFor(context)`, shape the result, map errors with `mapSqliteError()`; never held | map more errors |
| `usesWriter(context)` | protected | `true` for non-`Select`, inside transactions and when there are no read handles; side-effect free | route differently; both `handleFor()` and the writer gate in `executeOnDb()` follow it, so they stay in sync. See [Read handle pool](02-read-pool.md#services-and-extension-points) |
| `isTransportError(err)` | protected | `SQLITE_BUSY` and the other codes of `RETRYABLE_ERROR_CODES`; `isRetryableError(err)` asks it outside a transaction only | retry more error codes |
| `handleFor(context)` | protected | the writer when `usesWriter(context)`, else round-robin read handle | pick among read handles differently; to send a query to the writer, override `usesWriter()` instead, or the writer gate does not hold it |
| `beginStatement(options?)` | protected | `BEGIN TRANSACTION` | `BEGIN IMMEDIATE TRANSACTION`; see [Transactions](03-transactions.md#transaction-primitives-custom-implementation) |
| `SqliteTransactions.lockTableShared(table)`, on `driver.Transactions` | public | `DELETE FROM <table> WHERE 0` inside the transaction: takes the `RESERVED` lock | leave as is |
| `openReadPool(filename)`, `closeReadPool()` | protected | open `Max - 1` read-only handles / close them | change how read handles open |
| `executeStreamOnDb(stmt, params, options)` | public | steps one prepared statement on a read handle; throws `StreamNotSupported` when the read would go to the writer | leave as is; `stream()` calls it when `supportedFeatures().streaming` is `true` |
| `explain(sql, bindings, rawSql?)` | public | `EXPLAIN QUERY PLAN` as a `QueryPlan`; see [Query plans](06-query-dialect.md#query-plans) | leave as is |
| `rebuildTable(name, transform)` | public | the table rebuild behind `.modify()`; see [Modifying columns](04-schema-and-ddl.md#modifying-columns) | call it for a change SQLite has no `ALTER TABLE` form for |
| `transactionWithoutForeignKeys(run)` | public | a transaction with `PRAGMA foreign_keys` off around it | call `Transactions.schemaChange()` instead: it also checks the keys before the commit. See [Change a referenced table](04-schema-and-ddl.md#change-a-referenced-table-with-foreign-keys-enforced) |
| `warnAboutUnseenDatabase()` | protected | warns when `Database` is not `main` and read handles are open | override as a no-op when `usesWriter()` already routes those reads to the writer |
| `supportedFeatures()` | public | `{ events: false, insertReturning: true, nativeJson: false, concurrentTransactions: false, streaming, upsertGuard: true, upsertConflict: 'target', tableIndexes: true, tableForeignKeys: true, foreignKeyEnforcement: true, millisecondDateTimes: true }` | leave as is; the core picks key read-back and transaction queueing from it |
| `ping()` | public | `PRAGMA schema_version` on the writer; `false` without a writer or when it fails | probe something else |
| `foreignKeysEnforced()` | public | `PRAGMA foreign_keys` on the writer handle, without the writer gate (`_begin()` reads it while the gate is closed); `schema().foreignKeysEnforced()` answers from it | leave as is |
| `poolMetrics()` | public | `{ Size: writer + read handles, InUse: 0, Waiting: 0 }` | report other gauges |
| `Db`, `ReadPool` | protected fields | the `sqlite3.Database` writer and the read handles | use from a subclass |

The catalog reads are not driver members. `SqliteCatalogReader`, which `resolve()` registers `.as(CatalogReader)`, answers `schema().tableInfo()`, `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()` with the `PRAGMA` reflection above. To read extra metadata, for example column collations, subclass it and register the subclass `.as(CatalogReader)` in your driver's `resolve()`, after `super.resolve()`.

### `SqliteOrmDriver`: custom implementation

Subclass the driver when a connection needs something done to every handle or every statement. Give it its own driver string, so you choose which connections use it.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

/** Waits up to 5 s for a lock (sqlite3's default is 1 s) before failing with SQLITE_BUSY, on every handle. */
@Injectable('orm-driver-sqlite-patient')
@NewInstance()
export class PatientSqliteDriver extends SqliteOrmDriver {
  public async connect(): Promise<OrmDriver> {
    await super.connect();

    this.Db.configure('busyTimeout', 5000);
    this.ReadPool.forEach((handle) => handle.configure('busyTimeout', 5000));

    return this;
  }

}

export class PatientConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite-patient', Filename: './data/app.sqlite', Pool: { Max: 4 } }],
      },
    });
  }
}
```

`connect()` runs again on a health-check reconnect, so keep it repeatable.

## Important behaviour

- One writer handle per connection. All writes, schema changes and transactions of the connection share it, in the order they reach `sqlite3`.
- A failed open rejects promptly with the `sqlite3` error. `Orm` then wraps it in `OrmException('Failed to connect to database for connection <Name> ...')` with the original as `inner`.
- SQLite creates the file, not its directory. A missing directory fails with `SQLITE_CANTOPEN`.
- `:memory:` and `''` give a database that exists only while the connection is open. Every `Orm` boot starts empty and nothing applies the migrations to it, so the boot check fails with the pending migrations; migrate it in tests with `migrateTestDatabase()` from `@spinajs/orm/testing`, or set `db.MigrationCheck` to `off`.
- `ping()` reads `PRAGMA schema_version` on the writer, so the health probe fails on a closed handle and on a file that is not a database. A failed probe makes the core call `connect()` again, which closes the old writer first.
- `SQLITE_BUSY` outside a transaction is retried with `Resilience.MaxRetries` / `RetryDelay` / `MaxRetryDelay`. Each attempt already waits `sqlite3`'s busy timeout (1000 ms), so raise the timeout (see the sample above) to wait longer per attempt.
- `Schema` statements without bindings run with `sqlite3`'s `exec()`, so `schema().raw('A; B')` runs both. With bindings, and for `Transaction` statements, `run()` executes only the first statement of the string.
- Only unique and primary-key violations become `UniqueViolation` (a `ResourceDuplicated`), on inserts, upserts and updates alike. A `NOT NULL`, `CHECK` or foreign-key failure shares the `SQLITE_CONSTRAINT` code and becomes `ConstraintViolation`.
- A `Date` binding is written as the connection's `DatetimeValueConverter` writes it, in raw SQL too. `sqlite3` alone would bind it as epoch milliseconds, which never equals a stored datetime.
- A `bigint` is bound as its decimal text, as an `@Int64()` column binds it, because `sqlite3` has no `bigint` binding. A column converts the text to its own type; an expression does not, and SQLite sorts text above every number: write `HAVING SUM(Size) > CAST(? AS INTEGER)`, or pass a `number` to compare with an aggregate. A value past `Number.MAX_SAFE_INTEGER` is stored exactly, but `sqlite3` returns it as a rounded number and an `@Int64()` column throws on read: keep such values in a text column.
- Bind JSON as text: `sqlite3` reads a plain object as named parameters, and the statement fails with `SQLITE_RANGE: column index out of range`. A JSON model column stringifies its value itself.
- `tableInfo()` marks a column `Unique` when a unique index covers that column alone, because `onDuplicate()` without columns uses the `Unique` columns as its conflict target. Name a composite target there explicitly: `onDuplicate(['A', 'B'])`. A model upsert (`insert(InsertBehaviour.InsertOrUpdate)`, instance or static) finds a composite unique index itself, through `UniqueConstraints`. Table and index names are bound parameters of the `pragma_*()` functions.
- `tableInfo()` tolerates a missing `__orm_db_value_converters__` map: on a driver no `Orm` registered converters for, `DefaultValue` keeps the parsed value.
- `OrmException` messages read `at undefined@undefined`, because SQLite has no `User` or `Host`.

## Best practices

- Import the package for its side effect (`import '@spinajs/orm-sqlite'`) in the module that boots `Orm`. Without the import, `Orm` throws `ORM connection driver orm-driver-sqlite not registered`.
- Create the database directory before `Orm` resolves, eg. with `fs.mkdirSync(dir, { recursive: true })`.
- Use `Filename: ':memory:'` for tests; each `DI.resolve(Orm)` gets a clean database.
- Catch `UniqueViolation` (or `ResourceDuplicated` from `@spinajs/exceptions`) for duplicates, and `ConstraintViolation` with its `kind` for other constraint failures. Do not match on `inner.code` or the message.
- Send raw SQL that needs bindings one statement per `raw()` call.

## Patterns and antipatterns

```ts
// Don't: with bindings the statement runs through run(), which executes only the first statement
await driver.schema().raw('INSERT INTO audit (Note) VALUES (?); INSERT INTO audit (Note) VALUES (?)', ['a', 'b']);

// Do
await driver.schema().raw('INSERT INTO audit (Note) VALUES (?)', ['a']);
await driver.schema().raw('INSERT INTO audit (Note) VALUES (?)', ['b']);
```

```ts
// Don't: retrying inside a transaction is refused, so MaxRetries does not help a long transaction
await driver.transaction(async () => importEverything(driver));

// Do: commit in small transactions; a busy statement outside one is retried per Resilience
for (const batch of batches) {
  await driver.transaction(async () => importBatch(driver, batch));
}
```

## Examples

### Report a duplicate e-mail on sign-up

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver, UniqueViolation } from '@spinajs/orm';

export async function signUp(email: string): Promise<'created' | 'duplicate'> {
  const driver = DI.resolve<OrmDriver>('OrmConnection', ['main'])!;

  try {
    await driver.insert().into('accounts').values({ Email: email });
    return 'created';
  } catch (err) {
    // the unique index on Email; a NOT NULL failure is a ConstraintViolation and is rethrown
    if (err instanceof UniqueViolation) {
      return 'duplicate';
    }

    throw err;
  }
}
```

### Keep one database file per environment

`connect()` expands `Filename` with `format({}, ...)` from `@spinajs/configuration`. It replaces `${name}` and `${name:option}` with registered `ConfigVariable`s: `env`, `cwd`, `pid`, `uuid`, `hostname`, `date` and others. An unknown variable becomes an empty string.

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class PerEnvironmentConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'main',
        Connections: [
          {
            Name: 'main',
            Driver: 'orm-driver-sqlite',
            // ./data/app-production.sqlite when APP_ENV=production
            Filename: './data/app-${env:APP_ENV}.sqlite',
          },
        ],
      },
    });
  }
}
```

### Query an attached archive database

`ATTACH` runs as a `Schema` statement on the writer handle and lasts as long as the handle. Run it once, after `Orm` resolved: a second `ATTACH` under the same name fails with `database archive is already in use`, and a reconnect opens a new handle without it. Read handles do not see the attachment, so read the attached tables inside a transaction (which stays on the writer) or with `Pool.Max: 1`. A connection whose `Database` names a database other than `main` logs a warning at connect while it has read handles open, since its selects outside a transaction run on them.

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';

/** Call once at boot. */
export async function attachArchive() {
  const driver = DI.resolve<OrmDriver>('OrmConnection', ['main'])!;

  await driver.schema().raw(`ATTACH DATABASE './data/archive.sqlite' AS archive`);
}

export async function closedArchiveOrders() {
  const driver = DI.resolve<OrmDriver>('OrmConnection', ['main'])!;

  // database('archive') renders `archive`.`orders`, in inserts too; from('archive.orders') would quote it as one name
  return await driver.transaction(async () => driver.select().database('archive').from('orders').where('Status', 'closed'));
}
```

## Related

- [Read handle pool](02-read-pool.md): what `Pool.Max` opens and how `handleFor()` routes.
- [Extending the driver](07-extending-the-driver.md): every token `resolve()` registers.
- [`SqlDriver`](../orm-sql/01-sql-driver.md): `execute()`, logging and the `executeOnDb()` contract this driver implements.
- [Connections](../orm/01-connections.md): the `db.Connections` keys shared by all drivers.
- [Observability and resilience](../orm/13-observability-and-resilience.md): health probe, connection states and pool metrics.
