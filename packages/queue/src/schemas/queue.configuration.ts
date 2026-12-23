import { POSITIVE_DURATION_PATTERN } from './queue.outbox.configuration.js';

const JOB_STATUSES = ['created', 'executing', 'retrying', 'success', 'error', 'dead'];

export const QUEUE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/queue.configuration.schema.json',
  $configurationModule: 'queue',
  description: 'Queue configuration (queue.*); queue.routing and queue.outbox have their own schemas',
  type: 'object',
  properties: {
    default: { type: 'string', minLength: 1, default: 'black-hole' },
    connections: {
      type: 'array',
      // the keys the queue core reads; each transport's schema adds its own
      items: {
        type: 'object',
        properties: {
          service: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          retryDelay: { type: 'integer', minimum: 0 },
        },
      },
      default: [{ name: 'black-hole', service: 'BlackHoleQueueClient' }],
    },
    deduplicate: { type: 'boolean', default: true },
    deduplicateEvents: { type: 'boolean', default: false },
    // the string branch with its pattern comes first, as in the outbox schema: an integer branch first would take null as 0
    deduplicateTtl: { anyOf: [{ type: 'string', pattern: POSITIVE_DURATION_PATTERN }, { type: 'integer', minimum: 1 }], default: '7d' },
    retention: {
      type: 'object',
      properties: {
        service: { type: 'string', minLength: 1, default: 'DefaultJobRetentionService' },
        enabled: { type: 'boolean', default: false },
        interval: { type: 'integer', minimum: 1, default: 3_600_000 },
        maxAge: { type: 'integer', minimum: 0 },
        statuses: { type: 'array', items: { type: 'string', enum: JOB_STATUSES } },
      },
      default: {},
    },
    progress: {
      type: 'object',
      properties: {
        minDelta: { type: 'number', minimum: 0, default: 5 },
        minInterval: { type: 'integer', minimum: 0, default: 1000 },
      },
      default: {},
    },
  },
};
