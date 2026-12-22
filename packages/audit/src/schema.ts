import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

/** `audit.trails.<name>.retry.delay` as a string: milliseconds, seconds or minutes. */
export const RETRY_DELAY = /^(\d+)(ms|s|m)?$/;

const paths = { type: 'array', items: { type: 'string', minLength: 1 } };
const positive = { type: 'integer', minimum: 1 };
// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key silently and
// weaken the section. The enum is derived from the properties, so the two cannot drift.
const closed = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', propertyNames: { enum: Object.keys(properties) }, properties });
const retry = { attempts: { type: 'integer', minimum: 1, maximum: 10 }, delay: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', pattern: RETRY_DELAY.source }] } };
const trail = {
  store: { type: 'string', minLength: 1 },
  table: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,62}$' },
  connection: { type: 'string', minLength: 1 },
  onFailure: { enum: ['continue', 'reject'] },
  retry: closed(retry),
  integrity: { enum: ['none', 'sealed'] },
  omit: paths,
  mask: paths,
  hash: paths,
  retentionDays: positive,
  sink: { type: 'string', minLength: 1 },
  reader: { type: 'string', minLength: 1 },
  archiveConnection: { type: 'string', minLength: 1 },
};

// No defaults inside `trails`: trailConfig() lays a trail over the built-in of its name, which a schema default would hide.
// No default for deferred.blockCeilingMs: unset, it is 10 x deferred.timeoutMs.
// The root stays open: audit.http, audit.data, audit.ship and the like belong to other packages, each with its own schema.
export const AUDIT_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.configuration.schema.json',
  $configurationModule: 'audit',
  description: 'Audit trail configuration (audit.*)',
  type: 'object',
  properties: {
    trails: {
      type: 'object',
      propertyNames: { pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
      additionalProperties: closed(trail),
      default: {},
    },
    confirmTimeoutMs: { ...positive, default: 10000 },
    hashKey: { ...closed({ secret: { type: ['string', 'null'], minLength: 32, default: null } }), default: {} },
    deferred: {
      ...closed({
        flushMs: { ...positive, default: 1000 },
        maxBatch: { ...positive, default: 500 },
        maxBuffered: { ...positive, default: 10000 },
        timeoutMs: { ...positive, default: 2000 },
        blockCeilingMs: positive,
      }),
      default: {},
    },
  },
};

registerConfigurationSchemaAtImport(AUDIT_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class AuditConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_CONFIGURATION_SCHEMA);
  }
}
