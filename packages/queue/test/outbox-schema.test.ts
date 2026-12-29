import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { MigrationSource } from '@spinajs/orm';
import { outboxConfig, outboxMigrationName, outboxRetry, QueueOutboxMigrationSource, type IQueueOutboxConfig } from '../src/index.js';
import { bootOutbox, disposeOutbox, OrderPlaced, outboxRows } from './support/outbox-env.js';

chai.use(chaiAsPromised);
const { expect } = chai;

async function stored(): Promise<IQueueOutboxConfig> {
  return (await DI.resolve(Configuration)).get<IQueueOutboxConfig>('queue.outbox');
}

async function outboxMigrationNames(): Promise<string[]> {
  const sources = await DI.resolve(Array.ofType(MigrationSource));
  const source = sources.find((s) => s instanceof QueueOutboxMigrationSource);
  if (!source) throw new Error('QueueOutboxMigrationSource is not registered');
  return (await source.getMigrations()).map((m) => m.name);
}

describe('queue outbox: config, schema and table', function () {
  this.timeout(30_000);
  afterEach(disposeOutbox);

  it('fills the defaults from the schema and keeps an explicit value', async () => {
    await bootOutbox({ outbox: { batchSize: 7 } });
    const c = await stored();
    expect(c).to.include({ enabled: true, relay: false, mode: 'when-in-transaction', batchSize: 7, tick: 1000, claimTtl: 30_000, maxPublishMs: 10_000, maxAge: '24h', retention: '7d' });
    expect(c.backoff).to.deep.equal({ backoff: 'exponential', delay: '1s', maxDelay: '5m' });
  });

  it('defaults the connections to the default ORM connection', async () => {
    await bootOutbox({ rawOutbox: { connections: undefined } });
    expect((await stored()).connections).to.deep.equal(['default']);
  });

  it('refuses maxPublishMs at or above claimTtl on an enabled outbox only', () => {
    const outbox: IQueueOutboxConfig = { enabled: false, relay: true, mode: 'always', tick: 1000, batchSize: 100, maxAge: '24h', retention: '7d', backoff: { backoff: 'fixed', delay: 0, maxDelay: 0 }, connections: ['default'], claimTtl: 10_000, maxPublishMs: 10_000 };
    expect(() => outboxConfig({ ...outbox, enabled: true })).to.throw(/maxPublishMs/);
    expect(outboxConfig(outbox).enabled).to.equal(false);
  });

  for (const [name, outbox] of [
    ['an empty connection list', { connections: [] }],
    ['a bad retention', { retention: 'soon' }],
    ['a bad maxAge', { maxAge: 'later' }],
  ] as const) {
    it(`fails the boot on ${name}`, async () => {
      await expect(bootOutbox({ rawOutbox: outbox })).to.be.rejectedWith(InvalidConfiguration);
    });
  }

  it('maps backoff onto a NormalizedRetry without an attempt limit', async () => {
    await bootOutbox({ outbox: { backoff: { backoff: 'fixed', delay: '2s' } } });
    expect(outboxRetry(await stored())).to.deep.include({ attempts: Number.POSITIVE_INFINITY, backoff: 'fixed', delayMs: 2000, maxDelayMs: 300_000 });
  });

  it('names one migration per connection', () => {
    expect(outboxMigrationName('orders')).to.equal('QueueOutbox_orders_2026_11_16_00_00_00');
    expect(outboxMigrationName('billing-eu')).to.equal('QueueOutbox_billing_eu_2026_11_16_00_00_00');
  });

  it('hands one migration per database when a connection is listed under two names', async () => {
    // `default` is `orders` (db.DefaultConnection)
    await bootOutbox({ outbox: { connections: ['default', 'orders', 'billing'] } });
    expect(await outboxMigrationNames()).to.deep.equal([outboxMigrationName('orders'), outboxMigrationName('billing')]);
  });

  it('creates queue_outbox on every configured connection', async () => {
    const env = await bootOutbox();
    for (const driver of [env.orders, env.billing]) {
      await driver.insert().into('queue_outbox').values({ MessageId: 'm-1', Name: OrderPlaced.name, Type: 'EVENT', Message: '{}', Status: 'pending', Attempts: 0, AvailableAt: 1, CreatedAt: 1, ClaimEpoch: 0 });
      const [row] = await outboxRows(driver);
      expect(row).to.include({ MessageId: 'm-1', Status: 'pending', ClaimedBy: null, TraceParent: null, PublishedAt: null });
      expect(row.PublishedTo).to.deep.equal([]);
    }
  });

  it('hands no migration to the Orm while the outbox is off', async () => {
    await bootOutbox({ outbox: { enabled: false } });
    expect(await outboxMigrationNames()).to.deep.equal([]);
  });

  it('keeps numeric and string durations as they were written, through the schema the Bootstrappers register', async () => {
    await bootOutbox({ bootstrap: true, outbox: { maxAge: 3_600_000, retention: '2d', backoff: { backoff: 'fixed', delay: 1000, maxDelay: '5m' } } });
    const c = await stored();
    expect(c).to.include({ maxAge: 3_600_000, retention: '2d' });
    expect(c.backoff).to.deep.equal({ backoff: 'fixed', delay: 1000, maxDelay: '5m' });
    expect(outboxRetry(c)).to.deep.include({ backoff: 'fixed', delayMs: 1000, maxDelayMs: 300_000 });
  });

  it('reads a numeric string as milliseconds', async () => {
    await bootOutbox({ bootstrap: true, outbox: { retention: '86400000' } });
    expect((await stored()).retention).to.equal(86_400_000);
  });

  it('validates queue.outbox against its schema', async () => {
    // 1 ms is a number, so the type accepts it; the schema wants at least 10
    await expect(bootOutbox({ outbox: { tick: 1 } })).to.be.rejectedWith(InvalidConfiguration, /tick/);
  });

  it('refuses a duration without a unit that is not a number', async () => {
    await expect(bootOutbox({ outbox: { enabled: false, backoff: { delay: 'soon' } } })).to.be.rejectedWith(InvalidConfiguration, /delay/);
  });

  it('refuses null, a boolean, an empty string, a negative number and a fraction of a millisecond as a duration', async function () {
    this.timeout(120_000);
    // null and false would be stored as 0 and true as 1 by a schema whose integer branch came first
    for (const retention of [null, true, false, '', -5, 1.5]) {
      await expect(bootOutbox({ rawOutbox: { enabled: false, retention } }), JSON.stringify(retention)).to.be.rejectedWith(InvalidConfiguration, /retention/);
      await disposeOutbox();
    }
  });

  it('keeps zero where zero has a meaning, and refuses it for maxAge', async function () {
    this.timeout(60_000);
    await bootOutbox({ bootstrap: true, outbox: { retention: 0, backoff: { backoff: 'fixed', delay: 0, maxDelay: '0s' } } });
    expect((await stored()).retention).to.equal(0);
    expect((await stored()).backoff).to.deep.equal({ backoff: 'fixed', delay: 0, maxDelay: '0s' });
    await disposeOutbox();
    for (const maxAge of [0, '0s']) {
      await expect(bootOutbox({ outbox: { enabled: false, maxAge } }), JSON.stringify(maxAge)).to.be.rejectedWith(InvalidConfiguration, /maxAge/);
      await disposeOutbox();
    }
  });
});
