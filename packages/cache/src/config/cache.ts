// Values equal the schema defaults (test/config-defaults.test.ts).
const cache = {
  cache: {
    maxTtl: '1h',
    ttlJitter: 0.1,
    breaker: { failures: 5, resetAfter: '10s' },
    caches: {
      default: { store: 'MemoryCacheStore', maxEntries: 50_000, maxBytes: 134_217_728, consistency: 'eventual' },
    },
  },
};

export default cache;
