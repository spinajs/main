import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-fs.js';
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

describe('audit-fs shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    expect(await auditFsOf({})).to.deep.eq(shipped.audit.fs);
    expect(await auditFsOf({ audit: shipped.audit })).to.deep.eq(shipped.audit.fs);
  });

  it("gives a listed provider the access ['read', 'share'] and no trail of its own", async () => {
    expect(await auditFsOf({ audit: { fs: { providers: { x: {} } } } })).to.deep.eq({ trail: 'default', providers: { x: { access: ['read', 'share'] } } });
  });
});
