import { expect } from 'chai';
import 'mocha';
import { createTestApp } from '@spinajs/testing';
import shipped from '../src/config/cache-orm.js';
import { CACHE_ORM_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('cache-orm config defaults', () => {
  it('ships the values the schema fills into an empty cache.orm section', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false, schemas: [CACHE_ORM_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache', 'orm'])).to.deep.eq(shipped.cache.orm);
    } finally {
      await app.dispose();
    }
  });
});
