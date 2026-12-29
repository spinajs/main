import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// parseDuration's grammar (durable/src/duration.ts), units case-insensitive
const DURATION = { type: 'string', pattern: '^\\s*\\d+(\\.\\d+)?\\s*([mM][sS]|[sSmMhHdDwW])\\s*$' };
const MILLISECONDS = { type: 'integer', minimum: 0 };

// The validator coerces types and anyOf stops at its first valid branch. A plain string branch would turn 5000 into
// '5000' and pass; a number branch tried first would take null as 0 and true as 1. The pattern refuses all three, and
// the integer branch then keeps a number a number.
const duration = { anyOf: [DURATION, MILLISECONDS] };

export const WORKFLOW_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/workflow.configuration.schema.json',
  $configurationModule: 'workflow',
  description: 'Workflow engine configuration validation',
  type: 'object',
  properties: {
    enabled: { type: 'boolean', default: true },
    tick: { type: 'integer', minimum: 50, default: 1000 },
    concurrency: { type: 'integer', minimum: 1, default: 10 },
    leaseTtl: { type: 'integer', minimum: 3000, default: 60000 },
    shutdownGrace: { type: 'integer', minimum: 0, default: 30000 },
    maxStepResultBytes: { type: 'integer', minimum: 0, default: 262144 },
    compensateOnCancel: { type: 'boolean', default: false },
    // no default: it follows leaseTtl (resolveWorkflowConfig)
    compensationTimeout: { type: 'integer', minimum: 1 },
    outbox: { enum: ['when-used', 'required'], default: 'when-used' },
    retry: {
      type: 'object',
      default: {},
      properties: {
        attempts: { type: 'integer', minimum: 1, default: 3 },
        backoff: { enum: ['fixed', 'exponential'], default: 'exponential' },
        delay: { ...duration, default: '1s' },
        maxDelay: { ...duration, default: '5m' },
      },
    },
  },
};

registerConfigurationSchemaAtImport(WORKFLOW_CONFIGURATION_SCHEMA);
