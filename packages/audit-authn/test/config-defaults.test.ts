import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-authn.js';
import '../src/index.js';

const expect = chai.expect;

describe('audit-authn shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    for (const config of [{}, { audit: shipped.audit }]) {
      const app = await createTestApp({ bootstrap: false, config });
      try {
        expect(app.config.get(['audit', 'authn'])).to.deep.eq(shipped.audit.authn);
      } finally {
        await app.dispose();
      }
    }
  });
});
