import { expect } from 'chai';
import 'mocha';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-orm.js';
import '../src/index.js';
import '../src/queue/index.js';

const SECTIONS = ['seal', 'ship', 'queue'] as const;

async function sectionsOf(config: Record<string, unknown>): Promise<Record<string, unknown>> {
  const app = await createTestApp({ config });
  try {
    const cfg = DI.get(Configuration);
    return Object.fromEntries(SECTIONS.map((s) => [s, cfg?.get<unknown>(['audit', s])]));
  } finally {
    await app.dispose();
  }
}

describe('audit-orm shipped config', function () {
  this.timeout(30000);

  it('holds the schema defaults of audit.seal, audit.ship and audit.queue', async () => {
    expect(Object.keys(shipped)).to.deep.eq(['audit']);
    expect(await sectionsOf({})).to.deep.eq(shipped.audit);
  });

  it('passes the schemas unchanged', async () => {
    expect(await sectionsOf(structuredClone(shipped))).to.deep.eq(shipped.audit);
  });
});
