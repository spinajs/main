import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { POSITIVE_DURATION_PATTERN } from '@spinajs/util';

const DURATION = { type: 'string', pattern: POSITIVE_DURATION_PATTERN };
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

registerConfigurationSchemaAtImport(IDEMPOTENCY_CONFIGURATION_SCHEMA);
