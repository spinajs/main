import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import '../src/index.js';

const expect = chai.expect;

async function auditFsOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'fs']);
  } finally {
    await app.dispose();
  }
}

describe('audit-fs configuration defaults', function () {
  this.timeout(15000);

  it('come from the schema and pass it unchanged', async () => {
    const defaults = { trail: 'default', providers: {} };
    expect(await auditFsOf({})).to.deep.eq(defaults);
    expect(await auditFsOf({ audit: { fs: defaults } })).to.deep.eq(defaults);
  });

  it("gives a listed provider the access ['read', 'share'] and no trail of its own", async () => {
    expect(await auditFsOf({ audit: { fs: { providers: { x: {} } } } })).to.deep.eq({ trail: 'default', providers: { x: { access: ['read', 'share'] } } });
  });
});
