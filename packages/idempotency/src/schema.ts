import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// parseDuration's grammar (durable/src/duration.ts), units case-insensitive; the lookahead refuses a zero amount
const DURATION = { type: 'string', pattern: '^\\s*(?=\\d*\\.?\\d*[1-9])\\d+(\\.\\d+)?\\s*([mM][sS]|[sSmMhHdDwW])\\s*$' };
const MILLISECONDS = { type: 'integer', minimum: 1 };

/** The `idempotency` module (docs/idempotency/README.md); Ajv fills the defaults and refuses a wrong value at boot. */
export const IDEMPOTENCY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/idempotency.configuration.schema.json',
  $configurationModule: 'idempotency',
  description: 'Idempotency service configuration (idempotency.*)',
  type: 'object',
  properties: {
    store: { type: 'string', minLength: 1, default: 'OrmIdempotencyStore', description: 'Class name of the IdempotencyStore' },
    lease: { anyOf: [DURATION, MILLISECONDS], default: '30s', description: 'How long a claim holds without a renewal: a duration or milliseconds' },
    sweepBatch: { type: 'integer', minimum: 1, default: 500, description: 'Rows one sweep deletes at most' },
    sweepEvery: { ...DURATION, default: '5m', description: 'Interval of the builtin idempotency.sweep schedule that @spinajs/idempotency-scheduler registers' },
  },
};

// The http gate imports this package with import(), after the Configuration resolved: too late for a Bootstrapper.
registerConfigurationSchemaAtImport(IDEMPOTENCY_CONFIGURATION_SCHEMA);

// Again at boot: DI.clearCache() drops the import-time registration, and the schema holds the idempotency defaults.
@Injectable(Bootstrapper)
export class IdempotencyConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(IDEMPOTENCY_CONFIGURATION_SCHEMA);
  }
}
