import { POSITIVE_DURATION_PATTERN } from './queue.outbox.configuration.js';

const JOB_STATUSES = ['created', 'executing', 'retrying', 'success', 'error', 'dead'];

export const QUEUE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/queue.configuration.schema.json',
  $configurationModule: 'queue',
  description: 'Queue configuration (queue.*); queue.routing and queue.outbox have their own schemas',
  type: 'object',
  properties: {
    default: { type: 'string', minLength: 1, default: 'black-hole', description: 'Connection of messages without a route. The default drops them, so packages can emit events in an app without a broker.' },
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
    deduplicate: { type: 'boolean', default: true, description: 'Skips a job whose queue_jobs row is already success, error or dead: delivery is at-least-once.' },
    deduplicateEvents: { type: 'boolean', default: false, description: 'Deduplicates events per subscription through @spinajs/idempotency, for deduplicateTtl.' },
    // the string branch with its pattern comes first, as in the outbox schema: an integer branch first would take null as 0
    deduplicateTtl: { anyOf: [{ type: 'string', pattern: POSITIVE_DURATION_PATTERN }, { type: 'integer', minimum: 1 }], default: '7d' },
    retention: {
      type: 'object',
      description: 'Purge of queue_jobs rows older than maxAge ms, every interval ms, by the JobRetentionService named in service.',
      properties: {
        service: { type: 'string', minLength: 1, default: 'DefaultJobRetentionService' },
        enabled: { type: 'boolean', default: false },
        // Node sets a longer timer to 1 ms
        interval: { type: 'integer', minimum: 1, maximum: 2 ** 31 - 1, default: 3_600_000 },
        maxAge: { type: 'integer', minimum: 0 },
        statuses: { type: 'array', items: { type: 'string', enum: JOB_STATUSES } },
      },
      default: {},
    },
    progress: {
      type: 'object',
      description: 'A progress update that is not the last one and carries no meta is stored only after minDelta percent or minInterval ms.',
      properties: {
        minDelta: { type: 'number', minimum: 0, default: 5 },
        minInterval: { type: 'integer', minimum: 0, default: 1000 },
      },
      default: {},
    },
  },
};
