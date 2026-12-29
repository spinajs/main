import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import '../src/index.js';

const expect = chai.expect;

describe('audit-authn configuration defaults', function () {
  this.timeout(15000);

  it('come from the schema and pass it unchanged', async () => {
    for (const config of [{}, { audit: { authn: { trail: 'security' } } }]) {
      const app = await createTestApp({ bootstrap: false, config });
      try {
        expect(app.config.get(['audit', 'authn'])).to.deep.eq({ trail: 'security' });
      } finally {
        await app.dispose();
      }
    }
  });
});
