import { packageLibDirs } from '@spinajs/util';

const emailVerification = {
  system: {
    dirs: {
      cli: packageLibDirs('email-verification', 'cli'),
    },
  },
  // The schema defaults. The lists with entries (verifiers, lists.sources) stay in the schema only: package config arrays concatenate.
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

export default emailVerification;
