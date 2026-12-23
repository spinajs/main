import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

/** cache.redis: the keys below, and every option of ioredis (host, port, password, db, tls, sentinels, ...). */
export const CACHE_REDIS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/cache-redis.configuration.schema.json',
  $configurationModule: 'cache.redis',
  description: 'Redis connection of @spinajs/cache-redis (cache.redis.*); other keys are ioredis options',
  type: 'object',
  properties: {
    url: { type: 'string', minLength: 1, description: 'redis://[user:password@]host:port/db; the other keys apply on top of it' },
    keyPrefix: { type: 'string', minLength: 1, default: 'cache:', description: 'Prefix of every key and of the bump channel' },
    commandTimeout: { type: 'integer', minimum: 1, default: 500, description: 'Milliseconds a cache call waits for Redis, also while ioredis reconnects, before it reads a miss' },
    maxRetriesPerRequest: { type: 'integer', minimum: 0, default: 1, description: 'Retries of one command while ioredis reconnects' },
  },
};

registerConfigurationSchemaAtImport(CACHE_REDIS_CONFIGURATION_SCHEMA);

// Registered again at boot: uncaching '__configurationSchema__' drops the registration made at import.
@Injectable(Bootstrapper)
export class CacheRedisConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(CACHE_REDIS_CONFIGURATION_SCHEMA);
  }
}
