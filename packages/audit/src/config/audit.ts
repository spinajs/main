// Values equal the schema defaults (test/config-defaults.test.ts). No trail is listed: trailConfig() lays a configured
// trail over the built-in one of its name.
const audit = {
  audit: {
    trails: {},
    confirmTimeoutMs: 10000,
    hashKey: { secret: null as string | null },
    deferred: { flushMs: 1000, maxBatch: 500, maxBuffered: 10000, timeoutMs: 2000 },
  },
};

export default audit;
