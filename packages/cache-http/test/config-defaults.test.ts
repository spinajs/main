import { expect } from 'chai';
import 'mocha';
import { createTestApp } from '@spinajs/testing';
import shipped from '../src/config/cache-http.js';
import { CACHE_HTTP_CONFIGURATION_SCHEMA } from '../src/schema.js';

describe('cache-http config defaults', () => {
  it('ships the values the schema fills into an empty cache.http section', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false, schemas: [CACHE_HTTP_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache', 'http'])).to.deep.eq(shipped.cache.http);
    } finally {
      await app.dispose();
    }
  });

  it('fills the defaults from the registration made at import', async () => {
    const app = await createTestApp({ config: {}, bootstrap: false });
    try {
      expect(app.config.get(['cache', 'http'])).to.deep.eq(shipped.cache.http);
    } finally {
      await app.dispose();
    }
  });
});
