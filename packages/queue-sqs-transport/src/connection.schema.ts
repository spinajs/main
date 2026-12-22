// setTimeout fires at once for a longer delay
export const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The options a `queue.connections` entry gives {@link SqsQueueClient}. `null` is what an unset environment variable
 * reads as: it is taken where leaving the key out means "let AWS or the route decide".
 */
export const SQS_CONNECTION_OPTIONS_SCHEMA = {
  $id: 'spinajs/queue.sqs-connection.options.schema.json',
  description: 'Options of a queue.connections entry served by SqsQueueClient',
  type: 'object',
  required: ['name'],
  properties: {
    service: { type: 'string' },
    name: { type: 'string', minLength: 1 },
    defaultQueueChannel: { type: ['string', 'null'] },
    defaultTopicChannel: { type: ['string', 'null'] },
    defaultQueueDeadLetterChannel: { type: ['string', 'null'] },
    retryDelay: { type: 'integer', minimum: 0, default: 0 },
    // A key of a subclass is legal here and has no schema unless the subclass adds one, so no additionalProperties: false.
    options: {
      type: 'object',
      default: {},
      properties: {
        region: { type: ['string', 'null'], minLength: 1 },
        endpoint: { type: ['string', 'null'], format: 'uri' },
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
        visibilityTimeout: { type: ['integer', 'null'], minimum: 0, maximum: 43200 },
        receiveErrorBackoffMs: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 500 },
        receiveErrorBackoffMaxMs: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 10000 },
        retryMode: { type: 'string', enum: ['redrive', 'transport'], default: 'redrive' },
      },
    },

    // IQueueConnectionOptions keys SQS does not use: declared so that they raise no warning, and left unchecked.
    clientId: {},
    login: {},
    password: {},
    host: {},
    port: {},
    queue: {},
    reconnectDelay: {},
    heartbeatIncoming: {},
    heartbeatOutgoing: {},
    connectionTimeout: {},
    receiptTimeout: {},
    debug: {},
    credentialProvider: {},
  },
};
