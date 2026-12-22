import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, type ContainerSnapshot } from '@spinajs/di';
import shipped from '../src/config/queue.js';
import '../src/index.js';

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

describe('queue shipped config', () => {
  after(async () => {
    if (before) await DI.restore(before);
    DI.clearCache();
  });

  it('equals the schema defaults, but for an empty routing and the outbox connections', async () => {
    const defaults = await queueAfterBoot({});
    const { outbox, routing, ...rest } = defaults;
    const { outbox: shippedOutbox, ...shippedRest } = shipped.queue;
    expect(routing).to.deep.equal({});
    // config arrays concatenate, so a shipped list would add itself to the app's
    expect(outbox).to.deep.equal({ ...shippedOutbox, connections: ['default'] });
    expect(rest).to.deep.equal(shippedRest);
  });

  it('passes the schemas unchanged', async () => {
    const booted = await queueAfterBoot(JSON.parse(JSON.stringify(shipped)) as Json);
    expect(booted).to.deep.equal({ ...shipped.queue, routing: {}, outbox: { ...shipped.queue.outbox, connections: ['default'] } });
  });
});
