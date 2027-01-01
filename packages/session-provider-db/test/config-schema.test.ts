import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { SESSION_DB_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authn.session.db schema', function () {
  this.timeout(30000);

  afterEach(disposeTestApps);

  it('is registered at import', () => {
    expect(DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false)).to.include(SESSION_DB_CONFIGURATION_SCHEMA);
  });

  it('gives authn.session.db its defaults', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
    expect(app.config.get('authn.session.db')).to.deep.eq({ cleanupInterval: 600000, cleanupBatch: 500 });
  });

  it('refuses a batch below 1 and an interval setInterval cannot keep', async () => {
    for (const [key, value] of [
      ['cleanupBatch', 0],
      ['cleanupBatch', 1.5],
      ['cleanupInterval', -1],
      ['cleanupInterval', 2147483648],
    ] as const) {
      expect(await configurationViolations({ config: { authn: { session: { db: { [key]: value } } } } }), `${key} ${value}`).to.deep.equal([`authn.session.db.${key}`]);
    }
  });
});
