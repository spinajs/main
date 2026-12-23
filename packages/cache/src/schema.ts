import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

// parseDuration's grammar (src/duration.ts), units case-insensitive; the lookahead refuses a zero amount.
const DURATION = { type: 'string', pattern: '^\\s*(?=\\d*\\.?\\d*[1-9])\\d+(\\.\\d+)?\\s*([mM][sS]|[sSmMhHdDwW])\\s*$' };
const MILLISECONDS = { type: 'integer', minimum: 1 };

const CACHE_ENTRY = {
  type: 'object',
  properties: {
    store: { type: 'string', minLength: 1, default: 'MemoryCacheStore', description: 'Class name of the CacheStore' },
    maxEntries: { type: 'integer', minimum: 0, default: 50_000 },
    maxBytes: { type: 'integer', minimum: 0, default: 134_217_728 },
    consistency: { enum: ['eventual', 'strict'], default: 'eventual' },
    upper: { type: 'string', minLength: 1, description: 'TieredCacheStore: the upper tier, a MemoryCacheStore' },
    lower: { type: 'string', minLength: 1, description: 'TieredCacheStore: the shared store behind it' },
  },
};

/** Open at its root: cache.orm, cache.redis and later sections have schemas of their own. */
export const CACHE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/cache.configuration.schema.json',
  $configurationModule: 'cache',
  description: 'Cache configuration (cache.*)',
  type: 'object',
  properties: {
    maxTtl: { anyOf: [DURATION, MILLISECONDS], default: '1h', description: 'Cap of ttl + swr of every entry, counted from the reading of its tag versions' },
    ttlJitter: { type: 'number', minimum: 0, maximum: 0.5, default: 0.1, description: 'Every ttl is shortened by a random fraction of itself up to this, after the cap of maxTtl' },
    bus: { type: 'string', minLength: 1, description: 'Class name of the TagBus; unset: the registered bus with the highest preferTagBus rank' },
    breaker: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        failures: { type: 'integer', minimum: 1, default: 5, description: 'Store failures in a row after which it is not called for resetAfter' },
        resetAfter: { anyOf: [DURATION, MILLISECONDS], default: '10s', description: 'How long an open breaker skips the store before it lets one call through' },
      },
    },
    caches: {
      type: 'object',
      description: 'Named caches; an entry is open for the keys of its store',
      default: {},
      // The cache `default` is always there, with the entry defaults, also when cache.caches names only others.
      properties: { default: { ...CACHE_ENTRY, default: {} } },
      additionalProperties: CACHE_ENTRY,
    },
  },
};

registerConfigurationSchemaAtImport(CACHE_CONFIGURATION_SCHEMA);

// Registered again at boot: uncaching '__configurationSchema__' drops the registration made at import.
@Injectable(Bootstrapper)
export class CacheConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(CACHE_CONFIGURATION_SCHEMA);
  }
}
