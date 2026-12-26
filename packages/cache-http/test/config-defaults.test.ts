import { expect } from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import { CACHE_HTTP_CONFIGURATION_SCHEMA } from '../src/schema.js';

const shipped = { cache: { http: { timeout: 250, waitTimeout: 5000 } } };

describe('cache-http config defaults', () => {
  it('ships the values the schema fills into an empty cache.http section', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false, schemas: [CACHE_HTTP_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache', 'http'])).to.deep.eq(shipped.cache.http);
    } finally {
      await app.dispose();
    }
  });

  it('fills the defaults through CacheHttpConfigBootstrapper once the schema registered at import is gone', async () => {
    const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
    const saved = [...schemas()];
    // What a test that uncaches the schemas leaves: only a Bootstrapper registers the schema again.
    DI.uncache('__configurationSchema__');
    try {
      const bare = await createTestApp({ config: {}, bootstrap: false });
      try {
        expect(bare.config.get(['cache', 'http'])).to.eq(undefined);
      } finally {
        await bare.dispose();
      }
      const app = await createTestApp({ config: {} });
      try {
        expect(app.config.get(['cache', 'http'])).to.deep.eq(shipped.cache.http);
      } finally {
        await app.dispose();
      }
    } finally {
      DI.uncache('__configurationSchema__');
      for (const schema of saved) DI.register(schema).asValue('__configurationSchema__');
    }
  });
});
