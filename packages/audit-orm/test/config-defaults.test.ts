import { expect } from 'chai';
import 'mocha';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';

import '../src/index.js';
import '../src/queue/index.js';

import shipped from '../src/config/audit-orm.js';

const SECTIONS = ['seal', 'ship', 'queue'] as const;

const DEFAULTS = {
  seal: { settleSeconds: 30, batchSize: 1000, maxSeals: 100, keys: [], keylessUpTo: {} },
  ship: { batchSize: 200, maxBatches: 50, deliverTimeoutMs: 30000, runBudgetMs: 300000 },
  queue: { maxMessageBytes: 200000 },
};

async function sectionsOf(config: Record<string, unknown>): Promise<Record<string, unknown>> {
  const app = await createTestApp({ config });
  try {
    const cfg = DI.get(Configuration);
    return Object.fromEntries(SECTIONS.map((s) => [s, cfg?.get<unknown>(['audit', s])]));
  } finally {
    await app.dispose();
  }
}

describe('audit-orm configuration defaults', function () {
  this.timeout(30000);

  it('of audit.queue are in the package config too', () => {
    expect(shipped).to.deep.eq({ audit: { queue: DEFAULTS.queue } });
  });

  it('of audit.seal, audit.ship and audit.queue come from the schemas', async () => {
    expect(await sectionsOf({})).to.deep.eq(DEFAULTS);
  });

  it('pass the schemas unchanged', async () => {
    expect(await sectionsOf({ audit: structuredClone(DEFAULTS) })).to.deep.eq(DEFAULTS);
  });
});
