# Serve reads in parallel from a WAL database file

Let many requests read a SQLite file at once while one writer commits, and stream large results row by row. You switch the file to write-ahead logging (WAL) in a small driver subclass, size the read pool, and choose how transactions take their lock.

## When to use

- An HTTP service on SQLite where reads outnumber writes and slow reads should not hold up commits.
- A job that streams a large table with `stream()` and writes as it goes.
- Several processes (a web server and a worker) that write to the same file.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-sqlite`, `@spinajs/configuration`, `@spinajs/di`
- A file database set up as in [Set up a SQLite database file](01-set-up-a-database-file.md). WAL and read handles do nothing for `:memory:`.

## Steps

1. Subclass `SqliteOrmDriver` under its own driver string. Before `super.connect()`, open the file once and set `PRAGMA journal_mode = WAL`: the mode is stored in the file, and the driver reads it when it connects. After `super.connect()`, give every handle a longer busy timeout.
2. Return `BEGIN IMMEDIATE TRANSACTION` from `beginStatement()`, so a transaction takes the write lock when it starts, not at its first write.

```ts sample
import { format } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import sqlite3 from 'sqlite3';

function enableWal(filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filename, (openErr) => {
      if (openErr) {
        reject(openErr);
        return;
      }

      db.exec('PRAGMA journal_mode = WAL', (err) => db.close(() => (err ? reject(err) : resolve())));
    });
  });
}

@Injectable('orm-driver-sqlite-wal')
@NewInstance()
export class WalSqliteDriver extends SqliteOrmDriver {
  public async connect(): Promise<OrmDriver> {
    await enableWal(format({}, this.Options.Filename!));
    await super.connect();

    // sqlite3 waits 1 s for a lock before SQLITE_BUSY
    this.Db.configure('busyTimeout', 5000);
    this.ReadPool.forEach((handle) => handle.configure('busyTimeout', 5000));

    return this;
  }

  protected beginStatement(): string {
    return 'BEGIN IMMEDIATE TRANSACTION';
  }
}
```

3. Use the new driver string in the connection entry and size `Pool.Max` for your concurrent reads: `Max - 1` read-only handles.

```js
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-sqlite-wal',
        Filename: './data/app.sqlite',
        ForeignKeys: true,
        Pool: { Max: 8 },
      },
    ],
  },
};
```

4. Read in parallel, and stream. A `stream()` on this connection steps one prepared statement on a read handle, so the loop body can write while the stream is open.

```ts sample
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, OrmDriver, Primary } from '@spinajs/orm';

@Connection('main')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public Status: string;

  public CustomerId: number;
}

export async function dashboard(customerIds: number[]) {
  // each SELECT goes to the next read handle, so they run side by side
  return await Promise.all(customerIds.map((id) => Order.where({ CustomerId: id })));
}

export async function shipOpenOrders() {
  const orm = await DI.resolve(Orm);
  const driver = DI.resolve<OrmDriver>('OrmConnection', ['main'])!;

  if (!driver.supportedFeatures().streaming) {
    console.warn(`main streams by keyset: ${orm.Connections.get('main')!.poolMetrics().Size} handle(s) open`);
  }

  for await (const order of Order.where('Status', 'paid').order('Id').stream({ batchSize: 200 })) {
    await driver.update().in('orders').update({ Status: 'shipped' }).where({ Id: order.Id });
  }
}
```

## How it works

- **One writer, many readers.** Every write, schema change and transaction runs on the single writer handle. A `SELECT` outside a transaction goes to the next read-only handle, round-robin. SQLite allows one writer per file anyway, so more writer handles would only add `SQLITE_BUSY`. See [Read handle pool](../02-read-pool.md).
- **WAL.** In the default rollback journal, a read in progress keeps the writer from committing. In WAL, readers read the last committed state while the writer appends to the `-wal` file, so neither waits for the other.
- **Streaming.** `supportedFeatures().streaming` is `true` only with read handles on a WAL file. The driver reads the journal mode once, in `connect()`, and never changes it. Without WAL, `stream()` pages by keyset instead of holding a cursor. See [Streams](../../orm/20-streams.md#drivers).
- **Transactions.** Outermost transactions of one connection run one at a time; nested ones are savepoints. While a transaction is open, writes from other async paths wait for it, and reads on read handles see committed rows only. See [Transactions](../03-transactions.md).
- **`BEGIN IMMEDIATE`.** The default `BEGIN` is deferred: a transaction that reads first and writes later can fail with `SQLITE_BUSY` when another process took the write lock in between. `IMMEDIATE` takes the lock at `BEGIN`, waiting up to the busy timeout.
- **Retries.** A statement outside a transaction that still fails with `SQLITE_BUSY` is retried on the same handle per `Resilience.MaxRetries`, `RetryDelay` and `MaxRetryDelay`. Inside a transaction it fails at once and the transaction rolls back.

## Variations

- **Check the pool after boot.** `orm.Connections.get('main')!.poolMetrics().Size` is the writer plus the read handles that opened. A handle that fails to open is skipped with a `warn` log, so a value below `Pool.Max` means some reads share fewer handles.
- **Reads that must see the writer.** `ATTACH`, `TEMP` tables and per-connection pragmas sent with `schema().raw()` apply to the writer only. Run them and the reads that need them in one `driver.transaction()`, or override `usesWriter()`; see [Handle routing](../02-read-pool.md#handle-routing-custom-implementation).
- **Lock the database in a transaction.** `driver.Transactions.lockTableShared('orders')` inside a transaction takes SQLite's `RESERVED` lock on the whole file, keeping other writers in every process out until the transaction ends.

## Pitfalls

- **WAL set after boot.** `schema().raw('PRAGMA journal_mode = WAL')` on a running connection changes the file, but `stream()` keeps paging by keyset until the next `connect()`. Set it before `super.connect()` as above.
- **WAL on a network share.** WAL needs shared memory between the processes that open the file (the `-shm` file beside it). Keep the database on a local disk, and back it up with the `-wal` file or after a checkpoint.
- **Long transactions.** Every other outermost transaction and every write from another request waits for the open one. Commit in small batches; a long transaction also fails at once on `SQLITE_BUSY`, where an autocommit statement would be retried.
- **Concurrent writes in one request.** Run related writes in one `transaction()`, one after another. Do not open several transactions, or nested ones, under `Promise.all`: outermost transactions queue anyway, and savepoints of one transaction interleave.
- **An iterator dropped without `return()`.** A stream driven by hand with `next()` and abandoned holds its statement on the read handle until it is garbage-collected. `for await` with `break` releases it.

## See also

- [Read handle pool](../02-read-pool.md)
- [Transactions](../03-transactions.md): `beginStatement()`, the writer gate, `Transactions.lockTableShared()`
- [Connection and driver](../01-connection.md#sqliteormdriver-custom-implementation): overridable members of `SqliteOrmDriver`
- [Streams](../../orm/20-streams.md)
- [Observability and resilience](../../orm/13-observability-and-resilience.md): health probe and pool metrics
