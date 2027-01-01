import { QUEUE_CONNECTION_KEYS } from '@spinajs/queue';
import { MAX_TIMER_MS } from '@spinajs/util';

/** The options a `queue.connections` entry gives {@link SqsQueueClient}. A key with no default leaves the choice to AWS or the route. */
export const SQS_CONNECTION_OPTIONS_SCHEMA = {
  $id: 'spinajs/queue.sqs-connection.options.schema.json',
  description: 'Options of a queue.connections entry served by SqsQueueClient',
  type: 'object',
  required: ['name'],
  properties: {
    service: { type: 'string' },
    ...QUEUE_CONNECTION_KEYS,
    // A key of a subclass is legal here and has no schema unless the subclass adds one, so no additionalProperties: false.
    options: {
      type: 'object',
      default: {},
      properties: {
        region: { type: 'string', minLength: 1 },
        endpoint: { type: 'string', format: 'uri' },
        // no type: the SDK also takes a provider function
        credentials: {
          if: { type: 'object' },
          then: {
            type: 'object',
            required: ['accessKeyId', 'secretAccessKey'],
            properties: { accessKeyId: { type: 'string' }, secretAccessKey: { type: 'string' } },
          },
        },
        waitTimeSeconds: { type: 'integer', minimum: 0, maximum: 20, default: 20 },
        maxMessages: { type: 'integer', minimum: 1, maximum: 10, default: 1 },
        visibilityTimeout: { type: 'integer', minimum: 0, maximum: 43200 },
        receiveErrorBackoffMs: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 500 },
        receiveErrorBackoffMaxMs: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 10000 },
        retryMode: { type: 'string', enum: ['redrive', 'transport'], default: 'redrive' },
      },
    },
  },
};
