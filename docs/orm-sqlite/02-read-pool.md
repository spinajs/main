# Read handle pool

SQLite serializes writers at the file level, so a second writer handle buys nothing and invites `SQLITE_BUSY`. `SqliteOrmDriver` keeps one writer and uses `Pool.Max` to open `Max - 1` **read-only** handles, so concurrent `SELECT`s stop queueing behind each other and behind writes.

## How it works

1. **Open.** `connect()` calls `openReadPool(filename)` after the writer opened:
   1. Reads `Max` from `Lifecycle.resolvedPoolOptions()`: `Pool.Max`, else `10`.
   2. Closes any read handles still open.
   3. Stops when `Max <= 1`, or the trimmed filename is `:memory:` or `''`. Each handle on those would open its own private database.
   4. Opens `Max - 1` handles in parallel with `new sqlite3.Database(filename, sqlite3.OPEN_READONLY)`.
   5. Drops a handle that fails to open, with a `warn` log on `orm-driver-<Name>` (`could not open a read-only sqlite handle for <Name>`). The connection still works on the writer.
2. **Route.** `executeOnDb()` asks `handleFor(queryContext)` for a handle. `handleFor()` returns the writer when `usesWriter(queryContext)` is `true`, which the writer gate also reads:
   1. No read handles, or a `QueryContext` other than `Select`: the writer.
   2. A transaction in scope (`driver.Transactions.Current` is set): the writer.
   3. Otherwise the next read handle, round-robin.
3. **Report.** `poolMetrics()` returns `{ Size: 1 + read handles, InUse: 0, Waiting: 0 }`, or `Size: 0` when disconnected. `sqlite3` queues per handle internally, so there is nothing to count in `InUse` or `Waiting`.
4. **Close.** `disconnect()` calls `closeReadPool()` before closing the writer.

```mermaid
sequenceDiagram
  participant App
  participant D as SqliteOrmDriver
  participant W as writer handle
  participant R as read handles
  App->>D: Model.where(...) (Select)
  D->>D: handleFor(Select), no transaction
  D->>R: all(sql) on the next read handle
  App->>D: Model.update(...) (Update)
  D->>W: run(sql)
  App->>D: transaction(() => Model.where(...))
  D->>W: BEGIN, then all(sql) on the writer
```

### Streams

`stream()` steps one prepared statement on a read handle when `supportedFeatures().streaming` is `true`: at least one read handle is open, and the file was in WAL mode when `connect()` read `PRAGMA journal_mode`. The loop body can write through the writer meanwhile. The statement holds its read handle's snapshot until the loop ends or breaks.

Without WAL, or without read handles (`:memory:`, `Pool.Max: 1`), `stream()` pages by keyset instead, which needs `order()` on a model with a primary key. A model-less builder fails with `StreamNotSupported` there, and so does `driver.executeStreamOnDb()` whenever the read would go to the writer. See [Streams](../orm/20-streams.md) for the API and [Serve reads in parallel](recipes/03-serve-reads-in-parallel.md) for switching a file to WAL.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Pool.Max` | `number` | `10` | `>= 1` | Writer plus read handles. `1` disables the read pool. |

`Pool.Min`, `Pool.IdleTimeout` and `Pool.AcquireTimeout` are not read: every read handle opens at `connect()` and stays open until `disconnect()`.

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class ReportingConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        Connections: [
          // 1 writer + 7 read-only handles for a read-heavy dashboard
          { Name: 'main', Driver: 'orm-driver-sqlite', Filename: './data/app.sqlite', Pool: { Max: 8 } },
          // writer only
          { Name: 'jobs', Driver: 'orm-driver-sqlite', Filename: './data/jobs.sqlite', Pool: { Max: 1 } },
        ],
      },
    });
  }
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Handle routing | `SqliteOrmDriver.usesWriter(queryContext)` and `handleFor(queryContext)`, protected methods, per driver instance | writer for non-`Select` and transactions, round-robin read handles otherwise | none shipped | Override `usesWriter()` in a driver subclass to send more queries to the writer; `handleFor()` and the writer gate both follow it. Override `handleFor()` only to choose among `this.ReadPool`. |
| Read pool lifecycle | `openReadPool(filename)`, `closeReadPool()`, protected methods | opens `Max - 1` `OPEN_READONLY` handles / closes them all | none shipped | Override in a driver subclass; call `super` and then adjust `this.ReadPool`. |
| Pool gauges | `poolMetrics()`, public method | `Size` = writer + read handles | | Override to report a different size. |

### Handle routing: custom implementation

Override `usesWriter()` when some reads must see the writer's state: tables `ATTACH`ed on the writer, or `TEMP` tables. Call `super.usesWriter()` for every other case, so transactions keep their guarantee. A read sent to the writer this way also waits at the writer gate while another async path has a transaction open, so it never sees that transaction's uncommitted rows.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

/** Sends every read to the writer while an archive file is attached: the read handles do not see it. */
@Injectable('orm-driver-sqlite-archive-aware')
@NewInstance()
export class ArchiveAwareSqliteDriver extends SqliteOrmDriver {
  private archiveAttached = false;

  protected usesWriter(queryContext: QueryContext): boolean {
    return this.archiveAttached || super.usesWriter(queryContext);
  }

  /** One archive at a time: a second call fails while the first runs. */
  public async withArchive<T>(filename: string, read: () => Promise<T>): Promise<T> {
    await this.executeOnDb('ATTACH DATABASE ? AS archive', [filename], QueryContext.Schema);
    this.archiveAttached = true;
    try {
      return await read();
    } finally {
      this.archiveAttached = false;
      await this.executeOnDb('DETACH DATABASE archive', [], QueryContext.Schema);
    }
  }
}

export async function ordersOfYear(driver: ArchiveAwareSqliteDriver, year: number) {
  return await driver.withArchive(`./data/orders-${year}.sqlite`, async () => await driver.select().from('orders').database('archive'));
}
```

### Read pool lifecycle: custom implementation

Override `openReadPool()` to configure each read handle as it opens, eg. to let reads wait longer than `sqlite3`'s default 1000 ms busy timeout before failing with `SQLITE_BUSY`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

@Injectable('orm-driver-sqlite-waiting-readers')
@NewInstance()
export class WaitingReadersSqliteDriver extends SqliteOrmDriver {
  protected async openReadPool(filename: string): Promise<void> {
    await super.openReadPool(filename);

    // wait up to 5 s for the writer's commit to finish instead of failing the SELECT
    this.ReadPool.forEach((handle) => handle.configure('busyTimeout', 5000));
  }
}
```

## Important behaviour

- Only `QueryContext.Select` goes to a read handle. `Upsert` and `InsertReturning`, which also read rows, stay on the writer.
- `tableInfo()`, `tableIndexes()` and `tableForeignKeys()` read `SELECT * FROM pragma_table_info(?, ?)` and the like as `Select`, so outside a transaction they use read handles too. This form sees a schema change of the writer at once. A `PRAGMA index_list`, `index_info` or `foreign_key_list` of your own on a read handle can still answer from the schema that handle parsed earlier: use the `SELECT` form, or run it in a transaction.
- Read handles see only committed data. A write made on the writer outside a transaction waits for any open transaction, then autocommits before it resolves, so a later read sees it.
- Read handles do not share the writer's connection state: `ATTACH DATABASE`, `TEMP` tables and per-connection `PRAGMA`s set through `schema().raw()` apply to the writer only; a connection whose `Database` names such a schema warns at connect.
- Handles open with `OPEN_READONLY` and no `OPEN_CREATE`. The writer opens first and creates the file.
- A handle that fails to open is skipped silently apart from the `warn` log. `poolMetrics().Size` shows how many opened.
- `connect()` reopens the pool on every call, closing the old read handles first.
- `sqlite3` gives every handle a 1000 ms busy timeout. A read blocked by the writer's commit for longer fails with `SQLITE_BUSY`; outside a transaction the driver retries it per `Resilience.MaxRetries` (see [Errors](01-connection.md#errors)).

## Best practices

- Size `Pool.Max` for concurrent reads; writes do not benefit from it.
- Leave `Pool.Max` unset or `1` for `:memory:` databases. The driver ignores it there anyway.
- Run statements that change connection state (`ATTACH`, `PRAGMA`, `TEMP` tables) and the reads that depend on them inside one `driver.transaction()`, so both run on the writer.
- Watch `poolMetrics().Size` after start-up; a value below `Pool.Max` means some read handles failed to open.

## Patterns and antipatterns

```ts
// Don't: the SELECT may go to a read handle that never saw the TEMP table
await driver.schema().raw('CREATE TEMP TABLE report_ids (Id INTEGER)');
await driver.select().from('report_ids');

// Do: one transaction keeps both on the writer
await driver.transaction(async () => {
  await driver.schema().raw('CREATE TEMP TABLE report_ids (Id INTEGER)');
  return await driver.select().from('report_ids');
});
```

## Examples

### Check the pool after boot

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function assertReadPool(expected: number) {
  const orm = await DI.resolve(Orm);
  const { Size } = orm.Connections.get('main')!.poolMetrics();

  if (Size < expected) {
    throw new Error(`sqlite read pool opened ${Size - 1} of ${expected - 1} read handles`);
  }
}
```

## Related

- [Connection](01-connection.md): `connect()`, `executeOnDb()` and the other overridable members.
- [Transactions](03-transactions.md): why everything inside a transaction stays on the writer.
- [Observability and resilience](../orm/13-observability-and-resilience.md): the `orm_pool_size` gauge fed by `poolMetrics()`.
