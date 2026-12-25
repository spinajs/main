import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { DEFAULT_LIST_SOURCE } from '../src/schema.js';
import '../src/register-schema.js';

const DEFAULTS = {
  emailVerification: {
    enabled: false,
    store: 'MemoryEmailVerificationStore',
    timeoutMs: 3000,
    onError: 'allow',
    refuseCode: 'email_domain_refused',
    lru: { maxEntries: 10000, ttlSeconds: 300 },
    lists: { refreshSeconds: 30, minKeepRatio: 0.5 },
    dns: { servers: [], timeoutMs: 1500, tries: 2, ttl: { positive: 86400, negative: 3600 } },
    rdap: {
      bootstrapUrl: 'https://data.iana.org/rdap/dns.json',
      requestTimeoutMs: 2000,
      minAgeDays: 7,
      maxLookups: 4,
      rateLimitedTtlSeconds: 3600,
      ttl: { positive: 2592000, negative: 3600 },
    },
    http: { providers: [] },
    orm: { connection: 'email-verification-connection', cleanupIntervalMs: 600000 },
    redis: { keyPrefix: 'ev:' },
    dynamodb: { table: 'email-verification', config: {}, createTable: true },
  },
};

class NoSourcesConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {};
  }
}

describe('emailVerification configuration defaults', () => {
  after(() => {
    DI.unregister(NoSourcesConfiguration);
    DI.uncache(Configuration);
  });

  it('come from the schema', async () => {
    DI.uncache(Configuration);
    DI.register(NoSourcesConfiguration).as(Configuration);
    const cfg = await DI.resolve(Configuration);
    const lists = { ...DEFAULTS.emailVerification.lists, sources: [{ ...DEFAULT_LIST_SOURCE }] };
    expect(cfg.get('emailVerification')).to.deep.eq({
      ...DEFAULTS.emailVerification,
      verifiers: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }],
      lists,
    });
  });
});
