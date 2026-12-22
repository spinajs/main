import { Configuration, registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import shipped from './config/cache-orm.js';

export type OpaquePolicy = 'throw' | 'skip';

export type BulkWritesPolicy = 'table' | 'capture';

export interface TagLogSettings {
  readonly pollMs: number;
  readonly retentionHours: number;
  readonly lagWindowMs: number;
  readonly batch: number;
  readonly connection: string;
}

export interface CacheOrmSettings {
  readonly replicaGuardMs: number;
  readonly onOpaque: OpaquePolicy;
  readonly bulkWrites: BulkWritesPolicy;
  readonly tagLog: TagLogSettings;
}

/** The `cache.orm` section; the `cache` schema of `@spinajs/cache` is open at its root and leaves it to this package. */
export const CACHE_ORM_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/cache-orm.configuration.schema.json',
  $configurationModule: 'cache.orm',
  description: 'Query cache of the ORM (cache.orm.*)',
  type: 'object',
  properties: {
    replicaGuardMs: { type: 'integer', minimum: 0, default: 5000, description: 'A miss this soon after a bump of one of its tags reads the primary' },
    onOpaque: { enum: ['throw', 'skip'], default: 'throw', description: '.cache() on a statement whose reads cannot be described: throw, or run it uncached' },
    bulkWrites: { enum: ['table', 'capture'], default: 'table', description: "An update or delete whose rows are not known invalidates the whole table ('table') or the rows the ORM write capture reads ('capture')" },
    tagLog: {
      type: 'object',
      default: {},
      properties: {
        pollMs: { type: 'integer', minimum: 10, default: 1000, description: 'How often each process reads the tag log of every open connection' },
        retentionHours: { type: 'integer', minimum: 1, default: 24, description: 'Rows of the tag log older than this are deleted' },
        lagWindowMs: { type: 'integer', minimum: 0, default: 30000, description: 'How long a tail waits for a sequence that commits late' },
        batch: { type: 'integer', minimum: 1, default: 1000, description: 'Rows of the tag log read per select, up to 10 selects per poll' },
        connection: { type: 'string', minLength: 1, default: 'default', description: 'The connection that logs an invalidation made outside a write' },
      },
    },
  },
};

registerConfigurationSchemaAtImport(CACHE_ORM_CONFIGURATION_SCHEMA);

// Registered again at boot: uncaching '__configurationSchema__' drops the registration made at import.
@Injectable(Bootstrapper)
export class CacheOrmConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(CACHE_ORM_CONFIGURATION_SCHEMA);
  }
}

/** `cache.orm`, read on every call, so a test application or a reload sees its own values. */
export function cacheOrmSettings(): CacheOrmSettings {
  // No application has booted: the values the package ships apply.
  return DI.get(Configuration)?.get<CacheOrmSettings>(['cache', 'orm']) ?? shipped.cache.orm;
}
