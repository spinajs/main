// Values equal the schema defaults (test/config-defaults.test.ts).
const cacheRedis = {
  cache: {
    redis: {
      keyPrefix: 'cache:',
      commandTimeout: 500,
      maxRetriesPerRequest: 1,
    },
  },
};

export default cacheRedis;
