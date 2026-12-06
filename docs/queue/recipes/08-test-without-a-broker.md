# Test jobs and events without a broker

A test should prove that a job runs, retries and records its result, without RabbitMQ or ActiveMQ on the machine. `@spinajs/queue/testing` ships `MemoryQueueClient`, a transport that keeps messages in memory. In deferred mode you drive it by hand, with a fake clock for retry delays, and it applies the same retry and dead-letter rules as the real transports.

## When to use

- Unit and integration tests of jobs, event handlers and the code that emits them.
- Tests of retry behaviour: "fails once, succeeds on the retry", "dead-letters after three failures".
- CI without a broker container.

## What you need

- Packages: `@spinajs/queue` (its `/testing` subpath), `@spinajs/durable` (`Clock`, and `FakeClock` from `@spinajs/durable/testing`), and for jobs `@spinajs/orm` with `@spinajs/orm-sqlite`: the consumer writes the `queue_jobs` row.
- Any test runner. The sample uses `node:assert`; put the boot in `beforeEach` and the teardown in `afterEach`.

## Steps

1. Register a `FakeClock` as `Clock`, so retry delays pass only when you say so.
2. Load a test configuration: an in-memory SQLite connection named `queue`, and one `MemoryQueueClient` connection with `options: { broker, deferred: true }` as `queue.default`.
3. Create the queue tables with `migrateTestDatabase()`, then resolve `QueueService` and `consume()` the job.
4. Emit, then call `client.deliverAll()` to hand out what is due. A failed delivery is retried after its backoff on the fake clock: `clock.advance(ms)`, then `deliverAll()` again.
5. Assert on the job row, on `client.published` (everything emitted) and on `client.deadLettered`.
6. Tear down: `DI.dispose()`, `DI.clearCache()`, `MemoryBroker.drop(broker)`.

```ts sample
import assert from 'node:assert';
import '@spinajs/orm-sqlite';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Clock } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { Job, JobModel, QueueJob, QueueService } from '@spinajs/queue';
import { MemoryBroker, MemoryQueueClient } from '@spinajs/queue/testing';

const BROKER = 'erp-sync-tests';

class TestConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      db: {
        DefaultConnection: 'queue',
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'queue',
            Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
          },
        ],
      },
      queue: {
        default: 'memory',
        connections: [
          {
            service: 'MemoryQueueClient',
            name: 'memory',
            defaultQueueChannel: '/queue/test',
            defaultTopicChannel: '/topic/test',
            defaultQueueDeadLetterChannel: '/queue/test.dlq',
            retryDelay: 1000,
            options: { broker: BROKER, deferred: true },
          },
        ],
      },
    };
  }
}

@Job()
class SyncInvoiceToErp extends QueueJob {
  public static FailuresLeft = 0;

  public InvoiceId: number;

  public async execute() {
    if (SyncInvoiceToErp.FailuresLeft-- > 0) {
      throw new Error('ERP timeout');
    }
    return { erpId: `ERP-${this.InvoiceId}` };
  }
}

async function bootQueue() {
  const clock = new FakeClock(0);
  DI.register(() => clock).as(Clock);
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();

  const queue = await DI.resolve(QueueService);
  await queue.consume(SyncInvoiceToErp);
  return { clock, client: queue.get('memory') as MemoryQueueClient };
}

async function teardown() {
  await DI.dispose();
  DI.clearCache();
  MemoryBroker.drop(BROKER);
}

async function testRetriedJobSucceeds() {
  const { clock, client } = await bootQueue();
  try {
    SyncInvoiceToErp.FailuresLeft = 1;
    const jobId = await SyncInvoiceToErp.emit({ InvoiceId: 7, RetryCount: 2 });
    assert.strictEqual(client.published.length, 1);

    await client.deliverAll();
    let row = await JobModel.query().byJobId(jobId!).first();
    assert.strictEqual(row?.Status, 'retrying');
    assert.strictEqual(row?.LastError, 'ERP timeout');

    // first retry: retryDelay * 2^0
    await clock.advance(1000);
    await client.deliverAll();
    row = await JobModel.query().byJobId(jobId!).first();
    assert.strictEqual(row?.Status, 'success');
    assert.deepStrictEqual(row?.Result, { erpId: 'ERP-7' });
    assert.strictEqual(client.deadLettered.length, 0);
  } finally {
    await teardown();
  }
}

void testRetriedJobSucceeds();
```

## How it works

- `@spinajs/queue/testing` registers `MemoryQueueClient` under `QueueClient`, so `service: 'MemoryQueueClient'` selects it like any transport. Clients that name the same `options.broker` share subscribers, so a producer and a consumer client can talk in one process.
- With `deferred: true`, `emit()` only queues. `deliverAll()` hands out what is due on the injected `Clock`, in publish order: a job to the first subscription, an event to every subscription. A job waits until someone consumes it; an event nobody listens to is dropped.
- A rejected delivery is settled by the same `decideDelivery()` the real transports run: retried after the route's backoff, dead-lettered into `deadLettered`, or, for an event under the default `onEventFailure: 'drop'`, acked.
- Each delivery is a JSON copy of the message, as after a broker round trip, so a test catches fields that do not survive serialisation.

Options and the transport conformance suite: [Message ids and headers](../13-message-ids-and-headers.md#testing-with-the-memory-transport) and [Delivery contract](../11-delivery-contract.md#testing-a-transport).

## Variations

- **Dead-letter after the last retry.** Set `FailuresLeft` above `RetryCount`, advance the clock past each backoff and call `deliverAll()` each time; then `client.deadLettered[0]` holds the message, the dead-letter channel and the `x-error` and `x-retry-count` headers, and the row is `dead`.
- **Events only, no database.** Event handlers write no job row, so a test of an event needs no ORM: drop the `db` block and `migrateTestDatabase()`.
- **Immediate mode.** Without `deferred`, an event reaches every subscriber during `emit()`, and a job is only recorded until you call `client.deliver(message)`.
- **Assert what was emitted, run nothing.** Register a recording `QueueService` that keeps emitted messages in a list; see [Queue service: custom implementation](../09-queue-service.md#queue-service-custom-implementation).

## Pitfalls

- **Register `FakeClock` before `QueueService` is resolved.** The client injects `Clock` when it is built; a later registration is not seen, and retries wait in real time.
- **Retries are due only after their delay.** A `deliverAll()` without `clock.advance()` leaves a retry queued. Use `retryDelay: 0`, or a route `backoff` with `delayMs: 0`, when the test does not care about timing.
- **Use a fresh broker name per test**, or drop it in teardown: brokers are global to the process, and a leftover subscriber from an earlier test receives messages too.
- **Static state on the job class leaks between tests.** Reset it in each test, as `FailuresLeft` is reset above.

## See also

- [Message ids and headers](../13-message-ids-and-headers.md#testing-with-the-memory-transport)
- [Delivery contract](../11-delivery-contract.md)
- [Queue service](../09-queue-service.md)
- [Retry failed jobs and dead-letter the rest](03-retry-and-dead-letter.md)
