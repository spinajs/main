import { MAX_TIMER_MS } from '@spinajs/util';

/** Schemas of the `queue.connections` keys that mean the same on every transport: spread them into its options schema. */
export const QUEUE_CONNECTION_KEYS = {
  name: { type: 'string', minLength: 1 },
  defaultTopicChannel: { type: 'string', description: 'Channel of an event without a route' },
  defaultQueueChannel: { type: 'string', description: 'Channel of a job without a route' },
  defaultQueueDeadLetterChannel: { type: 'string', description: 'Dead-letter channel of a message whose route names none' },
  retryDelay: { type: 'integer', minimum: 0, default: 0, description: 'Base delay in milliseconds of the exponential backoff for failed messages whose route has no backoff' },
  shutdownTimeout: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 10_000, description: 'Milliseconds dispose() waits for running handlers; 0 does not wait' },
};
