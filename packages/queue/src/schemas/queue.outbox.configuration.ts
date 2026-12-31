import { DURATION_PATTERN, POSITIVE_DURATION_PATTERN } from '@spinajs/util';

// The order and the pattern both carry weight under the validator's type coercion. The string branch is first and
// passes only a duration with a unit; a number is coerced to a string there, fails the pattern, and the integer branch
// coerces it back. An integer branch tried first would take null as 0 and true as 1.
const duration = { anyOf: [{ type: 'string', pattern: DURATION_PATTERN }, { type: 'integer', minimum: 0 }] };
const positiveDuration = { anyOf: [{ type: 'string', pattern: POSITIVE_DURATION_PATTERN }, { type: 'integer', minimum: 1 }] };

export const QUEUE_OUTBOX_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/queue.outbox.configuration.schema.json',
  $configurationModule: 'queue.outbox',
  description: 'Transactional outbox of @spinajs/queue (queue.outbox.*)',
  type: 'object',
  properties: {
    enabled: { type: 'boolean', default: false },
    relay: { type: 'boolean', default: true },
    connections: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, default: ['default'] },
    mode: { type: 'string', enum: ['when-in-transaction', 'always'], default: 'when-in-transaction' },
    tick: { type: 'integer', minimum: 10, default: 1000 },
    batchSize: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
    claimTtl: { type: 'integer', minimum: 1000, default: 30_000 },
    maxPublishMs: { type: 'integer', minimum: 1, default: 10_000 },
    maxAge: { ...positiveDuration, default: '24h' },
    backoff: {
      type: 'object',
      properties: {
        backoff: { type: 'string', enum: ['fixed', 'exponential'], default: 'exponential' },
        delay: { ...duration, default: '1s' },
        maxDelay: { ...duration, default: '5m' },
      },
      additionalProperties: false,
      default: {},
    },
    retention: { ...duration, default: '7d' },
  },
  additionalProperties: false,
};
