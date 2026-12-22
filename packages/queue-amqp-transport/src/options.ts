import type { IQueueConnectionOptions } from '@spinajs/queue';

/** `options` of a connection entry. The whole object also goes to amqplib as socket options, so any Node socket or TLS option is allowed. */
export interface IAmqpClientOptions {
  prefetch: number;
  topicPrefix: string;
  vhost: string;
  emitRetries: number;
  [option: string]: unknown;
}

/** A connection entry after its check against the options schema of `AmqpQueueClient`: what the constructor takes. */
export interface IAmqpConnectionOptions extends IQueueConnectionOptions {
  host: string;
  reconnectDelay: number;
  receiptTimeout: number;
  retryDelay: number;
  options: IAmqpClientOptions;
}

// setTimeout fires at once past 2^31 - 1 ms
const MAX_TIMER_MS = 2 ** 31 - 1;

const UINT16_MAX = 65535;

// a lazy config value (eg. fs-path://) may read as null
const optionalText = { type: ['string', 'null'] };

export const AMQP_CONNECTION_OPTIONS_SCHEMA = {
  type: 'object',
  description: 'One queue.connections entry served by AmqpQueueClient',
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1 },
    host: { type: 'string', minLength: 1, default: 'localhost', description: 'Host name, IP address, or amqp:// / amqps:// URL' },
    port: { type: ['integer', 'null'], minimum: 1, maximum: UINT16_MAX, description: 'Used when the host has no port of its own. Unset: 5671 for an amqps URL, else 5672' },
    login: optionalText,
    password: optionalText,
    clientId: optionalText,
    defaultTopicChannel: optionalText,
    defaultQueueChannel: optionalText,
    defaultQueueDeadLetterChannel: optionalText,
    reconnectDelay: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 5000, description: 'Milliseconds before each reconnect attempt' },
    receiptTimeout: { type: 'integer', minimum: 1, maximum: MAX_TIMER_MS, default: 5000, description: 'Milliseconds one publish attempt waits for the broker ack' },
    retryDelay: { type: 'integer', minimum: 0, default: 0, description: 'Base delay of job retries in milliseconds; emit retries use 200 when it is 0' },

    // legal for every transport, not used by this one
    queue: optionalText,
    credentialProvider: optionalText,
    heartbeatIncoming: { type: 'integer', minimum: 0 },
    heartbeatOutgoing: { type: 'integer', minimum: 0 },
    connectionTimeout: { type: 'integer', minimum: 0 },
    debug: { type: 'boolean' },

    options: {
      type: 'object',
      default: {},
      properties: {
        prefetch: { type: 'integer', minimum: 0, maximum: UINT16_MAX, default: 1, description: 'Unacked messages each consumer may hold; 0 means no limit' },
        topicPrefix: { type: 'string', default: '/topic/', description: 'Channels starting with it are fanout exchanges, every other one is a work queue' },
        vhost: { type: 'string', default: '/', description: 'Not used when host is a URL' },
        emitRetries: { type: 'integer', minimum: 0, default: 3, description: 'Retries after the first publish attempt' },

        heartbeat: { type: 'integer', minimum: 0, maximum: UINT16_MAX, description: 'Seconds' },
        frameMax: { type: 'integer', minimum: 0 },
        locale: { type: 'string' },

        timeout: { type: 'integer', minimum: 0, description: 'Socket connect timeout in milliseconds' },
        noDelay: { type: 'boolean' },
        keepAlive: { type: 'boolean' },
        keepAliveDelay: { type: 'integer', minimum: 0 },
        clientProperties: { type: 'object' },
        credentials: { type: 'object', description: 'amqplib credentials, eg. credentials.external()' },

        // no type: text, a Buffer, or a list of them
        ca: {},
        cert: {},
        key: {},
        passphrase: { type: 'string' },
        servername: { type: 'string' },
        rejectUnauthorized: { type: 'boolean' },
      },
    },
  },
};
