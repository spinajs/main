import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

/** cache.redis: the keys below, and every option of ioredis (host, port, password, db, tls, sentinels, ...). */
export const CACHE_REDIS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/cache-redis.configuration.schema.json',
  $configurationModule: 'cache.redis',
  description: 'Redis connection of @spinajs/cache-redis (cache.redis.*); other keys are ioredis options',
  type: 'object',
  properties: {
    // The patterns of url and password also refuse a secret that could not be read: it stays here as its `proto://` text.
    url: { type: 'string', pattern: '^rediss?://', description: 'redis://[user:password@]host:port/db, rediss:// for TLS; what it names wins over the key of the same name' },
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    path: { type: 'string', minLength: 1, description: 'Unix socket; replaces host and port' },
    username: { type: 'string' },
    password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } },
    db: { type: 'integer', minimum: 0 },
    tls: { type: 'object' },
    keyPrefix: { type: 'string', minLength: 1, default: 'cache:', description: 'Prefix of every key and of the channels `bumps` (RedisTagBus) and `messages` (RedisMessageTransport)' },
    commandTimeout: { type: 'integer', minimum: 1, default: 500, description: 'Milliseconds one Redis command waits, also while ioredis reconnects, before it fails; a cache call can send two' },
    maxRetriesPerRequest: { type: 'integer', minimum: 0, default: 1, description: 'Retries of one command while ioredis reconnects' },
  },
};

registerConfigurationSchemaAtImport(CACHE_REDIS_CONFIGURATION_SCHEMA);
