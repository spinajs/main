# Outbox table and classes

The [transactional outbox](10-outbox.md) keeps its messages in the `queue_outbox` table and works through three classes: `OutboxWriter` writes a row, `OutboxRelay` publishes it, `OutboxStore` holds the statements on the table, except those of `deleteOutboxMessages()`. An app that only emits needs none of them. Use this page to write an admin tool for dead rows, to drive the relay in a test or a separate process, or to read the table with SQL.

## Schema

### `queue_outbox`

One table on every connection of `queue.outbox.connections`. Every time is database time in epoch milliseconds.

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | `bigint`, primary key, auto increment | The relay reads due rows in this order |
| `MessageId` | `varchar(128)`, not null, unique, compared exactly | The message's id. A repeated emit of one id writes nothing |
| `Name` | `varchar(128)`, not null | Message class name |
| `Type` | `varchar(8)`, not null | `JOB` or `EVENT` |
| `Message` | `longtext`, not null | The whole message as JSON, `Headers` included |
| `Status` | `varchar(12)`, not null | `pending`, `published` or `dead` |
| `Attempts` | `int`, not null, default `0` | Failed publishes so far |
| `AvailableAt` | `bigint`, not null | A pass before this time leaves the row alone |
| `CreatedAt` | `bigint`, not null | Emit time. `queue.outbox.maxAge` counts from here |
| `PublishedAt` | `bigint`, nullable | Publish time. `queue.outbox.retention` counts from here |
| `PublishedTo` | `longtext`, nullable | JSON array of the queue connections that confirmed the message. A retry skips them |
| `LastError` | `longtext`, nullable | Message of the last failed publish, cut to 4000 characters |
| `TraceParent` | `varchar(55)`, nullable | `traceparent` of the emit |
| `ClaimedBy` | `varchar(64)`, nullable | `replicaId` of the relay that holds the row |
| `ClaimedUntil` | `bigint`, nullable | End of that claim. After it, any relay may take the row |
| `ClaimEpoch` | `int`, not null, default `0` | Goes up with every claim, so a relay that lost its claim cannot write |

Indexes: `queue_outbox_due` on (`Status`, `AvailableAt`, `Id`) and `queue_outbox_published` on (`Status`, `PublishedAt`).

```mermaid
stateDiagram-v2
  [*] --> pending: emit() in a transaction
  pending --> published: broker confirmed
  pending --> pending: publish failed, wait for the backoff
  pending --> dead: publish failed at maxAge or older
  dead --> pending: an operator re-drives it
  published --> [*]: deleted after retention
```

### Migration

The table has one migration per connection, named `QueueOutbox_<connection>_2026_11_16_00_00_00`. `<connection>` is the name in `db.Connections`, also when the configuration says `default` or an alias, with every character other than a letter or a digit replaced by `_`. The migration runs with the other migrations of that connection, and only while `queue.outbox.enabled` is `true`. Turning the outbox off later leaves the table in place.

`QueueOutboxMigrationSource` supplies these migrations to the ORM. It is a `MigrationSource` ([Migrations](../orm/10-migrations.md)); there is nothing to register or call. `outboxMigrationName(connection)` returns the name, for a deployment script that checks whether the table is there.

## API

### `OutboxRelay`

Resolve it with `DI.resolve(OutboxRelay, [options])`. One instance exists per `replicaId`; without one, the process shares a single relay.

| `OutboxRelayOptions` | Default | Meaning |
| --- | --- | --- |
| `replicaId` | host name, process id and a random part | The name written to `ClaimedBy`. At most 64 characters |
| `autoStart` | `true` | `false`: no timer runs, and you call `tick()` |
| `random` | `Math.random` | Jitter of the backoff. A test passes a fixed function |

| Member | Meaning |
| --- | --- |
| `tick()` | One pass over every connection. Calls during a pass share it |
| `start()` | Starts the timer loop. `resolve()` calls it unless `autoStart` or `queue.outbox.relay` is `false` |
| `stop()` | Ends the loop and waits for the pass in progress, at most `claimTtl` |
| `nudge(connection)` | Runs a pass now instead of at the next `tick`. The queue service calls it after a commit. Does nothing while the loop is stopped |
| `drained()` | Resolves when the pass in progress ends, at once when there is none. Use it in a test before you assert |

### `OutboxWriter`

A singleton that decides whether an emit goes to the table. `DefaultQueueService.emit()` calls it; a [queue service of your own](09-queue-service.md) that keeps the outbox does the same.

| Member | Meaning |
| --- | --- |
| `Config` | The `queue.outbox` block with every default filled in |
| `ready()` | Checks the outbox connections and reads database time. Call it when your service starts, so a wrong setup fails there |
| `enlistOn(message)` | Writes the row when the [rules of `emit()`](10-outbox.md#what-emit-does) say so and returns the `OutboxTarget` (`connection`, `driver`). `undefined` means "publish it yourself". The message needs a `MessageId` |
| `enlist(message)` | The same, but answers `true` or `false` |

### `OutboxStore`

`new OutboxStore(driver)` reads and writes `queue_outbox` on one ORM driver.

| Method | Meaning |
| --- | --- |
| `find(messageId)` | The row of one message, or `undefined` |
| `insert(row)` | Inserts, or answers `false` when the `MessageId` is already there |
| `due(now, limit)` | Pending rows whose time has come and that nobody holds |
| `claim(row, owner, ttlMs, now)` | Takes a row of `due()`. Returns an `OutboxClaim`, or `null` when another relay was faster |
| `markPublished(claim, publishedTo, now)` | Ends the claim with `published` |
| `markFailed(claim, failure)` | Ends the claim with an `OutboxFailure`: `Status`, `Attempts`, `AvailableAt`, `LastError`, `PublishedTo` |
| `release(claim)` | Gives the row back unpublished |
| `drop(claim)` | Deletes the claimed row |
| `purgePublished(before, limit)` | Deletes at most `limit` rows published before `before`, and returns how many |

The four methods that take a claim answer `false` when another relay took the row over meanwhile, and then they changed nothing.

### Other exports

| Export | Meaning |
| --- | --- |
| `deleteOutboxMessages(match)` | Deletes the rows whose message `match(message)` accepts, on every outbox connection and in every status. Returns the number. Use it when a tenant or a user is removed. It reads the whole table, 500 rows at a time |
| `OUTBOX_TABLE` | `'queue_outbox'` |
| `OutboxRow`, `OutboxStatus`, `NewOutboxRow` | A row as `OutboxStore` returns it (numbers as `number`, `PublishedTo` as an array), its status, and what `insert()` takes |
| `newOutboxRow(message, messageId, now)` | Builds what `insert()` takes from a message |
| `hydrateOutboxMessage(json)` | Turns the `Message` column back into a message, with `CreatedAt` as a `DateTime`. Throws `TypeError` for anything else |
| `OUTBOX_MESSAGE_ID_MAX`, `OUTBOX_LAST_ERROR_MAX` | `128` and `4000`, the lengths above |
| `IQueueOutboxConfig`, `IQueueOutboxBackoff`, `OutboxMode` | Types of the `queue.outbox` block, its `backoff` and its `mode` ([Configuration](10-outbox.md#configuration)) |
| `OutboxAmbiguousTransaction`, `OutboxConnectionNotCovered`, `OutboxMessageIdConflict` | What `emit()` throws, all `InvalidOperation` ([What `emit()` does](10-outbox.md#what-emit-does)) |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Relay | `OutboxRelay`; one instance per `replicaId` | itself | none | Not selected by configuration. Decide what a relay may send with `QueueMessageHook.beforeRelay()` ([Message hooks](06-message-hooks.md)) |
| Writer | `OutboxWriter`; singleton | itself | none | Subclass it and register the subclass with `DI.register(MyWriter).as(OutboxWriter)` before `QueueService` is resolved |
| Broker publish | `QueueService.publishDirect()` | `DefaultQueueService` | your own | The relay sends every row through it ([Queue service](09-queue-service.md)) |

## Important behaviour

- **Rows are claimed with a fence.** Do not `UPDATE` a pending row by hand while a relay runs: the relay may be publishing it. Dead and published rows are safe to change.
- **A row deleted while it is claimed can still be sent once.** The relay read it before the delete.
- **The relay takes its time from the database**, not from the host. A tool that writes `AvailableAt` or `CreatedAt` does the same, with `DbClock` of [`@spinajs/durable`](../durable/README.md).

## Examples

### Re-drive the dead messages of one class

```ts sample
import { DI } from '@spinajs/di';
import { DbClock } from '@spinajs/durable';
import { IWhereBuilder, Orm, rowsAffected } from '@spinajs/orm';
import { OUTBOX_TABLE, OutboxStatus } from '@spinajs/queue';

const DEAD: OutboxStatus = 'dead';

/** Lets the relay try the dead messages of one class again, after its cause is fixed. */
export async function redriveDead(messageName: string, connection = 'default') {
  const driver = (await DI.resolve(Orm)).Connections.get(connection);
  if (!driver) throw new Error(`No ORM connection ${connection}`);

  const time = DI.resolve(DbClock);
  await time.sync();
  const now = time.now();

  const result = await driver
    .update()
    .in(OUTBOX_TABLE)
    // CreatedAt too: a row older than maxAge dies again on its next failure
    .update({ Status: 'pending', AvailableAt: now, CreatedAt: now })
    .where(function (this: IWhereBuilder<unknown>) {
      this.where('Status', DEAD).where('Name', messageName);
    });
  return rowsAffected(result);
}
```

`PublishedTo` stays, so a connection that already confirmed the message does not get it again.

### Test that a message follows the transaction

With `relay: false` in the configuration, only the relay that the test drives publishes.

```ts sample
import assert from 'node:assert';
import '@spinajs/orm-sqlite';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { Event, OutboxRelay, OutboxStore, QueueEvent, QueueService } from '@spinajs/queue';
import { MemoryBroker, MemoryQueueClient } from '@spinajs/queue/testing';

class TestConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      db: {
        DefaultConnection: 'main',
        Aliases: { queue: 'main' },
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'main', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
      },
      queue: {
        default: 'memory',
        connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test', options: { broker: 'outbox-tests' } }],
        // relay: false, so only the relay the test drives publishes
        outbox: { enabled: true, relay: false, connections: ['main'] },
      },
    };
  }
}

@Event()
class OrderPlaced extends QueueEvent {
  public OrderId: number;
}

async function testOutboxFollowsTheTransaction() {
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();
  const driver = (await DI.resolve(Orm)).Connections.get('main')!;
  const client = (await DI.resolve(QueueService)).get('memory') as MemoryQueueClient;
  const relay = await DI.resolve(OutboxRelay, [{ replicaId: 'test', autoStart: false }]);

  // rolled back: no row, nothing to publish
  await assert.rejects(
    driver.transaction(async () => {
      await OrderPlaced.emit({ OrderId: 1, MessageId: 'order-1' });
      throw new Error('no stock');
    }),
  );
  await relay.tick();
  assert.strictEqual(client.published.length, 0);

  // committed: the row waits until a pass publishes it
  await driver.transaction(() => OrderPlaced.emit({ OrderId: 2, MessageId: 'order-2' }));
  assert.strictEqual(client.published.length, 0);
  await relay.tick();
  assert.deepStrictEqual(client.published.map((m) => m.MessageId), ['order-2']);

  const row = await new OutboxStore(driver).find('order-2');
  assert.strictEqual(row?.Status, 'published');
  assert.deepStrictEqual(row?.PublishedTo, ['memory']);

  await DI.dispose();
  MemoryBroker.drop('outbox-tests');
}

void testOutboxFollowsTheTransaction();
```

## Related

- [Transactional outbox](10-outbox.md): configuration, guarantees and operation.
- [Emit with your transaction](recipes/05-emit-with-your-transaction.md): the recipe for an app.
- [`@spinajs/durable`](../durable/README.md#rowlease): the row lease behind the claims.
- [Tracking hooks](07-tracking-hooks.md): they do not wrap the outbox statements.
