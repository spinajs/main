import type { CacheOrmSettings } from '../config.js';

// Values equal the schema defaults (test/config-defaults.test.ts).
const cacheOrm: { cache: { orm: CacheOrmSettings } } = {
  cache: {
    orm: {
      replicaGuardMs: 5000,
      onOpaque: 'throw',
      bulkWrites: 'table',
      tagLog: { pollMs: 1000, retentionHours: 24, lagWindowMs: 30_000, batch: 1000, connection: 'default' },
    },
  },
};

export default cacheOrm;
