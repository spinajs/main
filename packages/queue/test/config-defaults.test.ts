import 'mocha';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, type ContainerSnapshot } from '@spinajs/di';
import '../src/index.js';

chai.use(chaiAsPromised);

const shipped = {
  queue: {
    default: 'black-hole',
    connections: [{ name: 'black-hole', service: 'BlackHoleQueueClient' }],
    deduplicate: true,
    deduplicateEvents: false,
    deduplicateTtl: '7d',
    retention: { service: 'DefaultJobRetentionService', enabled: false, interval: 3600000 },
    progress: { minDelta: 5, minInterval: 1000 },
    outbox: {
      enabled: false,
      relay: true,
      mode: 'when-in-transaction',
      tick: 1000,
      batchSize: 100,
      claimTtl: 30000,
      maxPublishMs: 10000,
      maxAge: '24h',
      backoff: { backoff: 'exponential', delay: '1s', maxDelay: '5m' },
      retention: '7d',
    },
  },
};

type Json = Record<string, unknown>;

let source: Json = {};

class ShippedConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { ...source, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] } };
  }
}

let before: ContainerSnapshot | undefined;

/** The `queue` section after the schemas the queue registers at import validated `value`. */
async function queueAfterBoot(value: Json): Promise<Json> {
  if (before) await DI.restore(before);
  DI.clearCache();
  before = DI.snapshot();
  source = value;
  DI.register(ShippedConf).as(Configuration);
  return (await DI.resolve(Configuration)).get<Json>('queue');
}

describe('queue configuration defaults', () => {
  after(async () => {
    if (before) await DI.restore(before);
    DI.clearCache();
  });

  it('come from the schemas', async () => {
    const defaults = await queueAfterBoot({});
    const { outbox, routing, ...rest } = defaults;
    const { outbox: shippedOutbox, ...shippedRest } = shipped.queue;
    expect(routing).to.deep.equal({});
    expect(outbox).to.deep.equal({ ...shippedOutbox, connections: ['default'] });
    expect(rest).to.deep.equal(shippedRest);
  });

  it('pass the schemas unchanged', async () => {
    const booted = await queueAfterBoot(JSON.parse(JSON.stringify(shipped)) as Json);
    expect(booted).to.deep.equal({ ...shipped.queue, routing: {}, outbox: { ...shipped.queue.outbox, connections: ['default'] } });
  });

  it('refuse a retention interval that a timer cannot hold or that is not a number', async () => {
    const boot = (interval: unknown) => queueAfterBoot({ queue: { retention: { interval } } });
    expect((await boot(2 ** 31 - 1)).retention).to.include({ interval: 2 ** 31 - 1 });
    await expect(boot('30d')).to.be.rejectedWith('queue.retention.interval must be integer');
    await expect(boot(30 * 24 * 60 * 60 * 1000)).to.be.rejectedWith('queue.retention.interval must be <= 2147483647');
  });
});
