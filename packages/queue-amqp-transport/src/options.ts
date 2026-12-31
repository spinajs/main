import { QUEUE_CONNECTION_KEYS, type IQueueConnectionOptions } from '@spinajs/queue';
import { MAX_TIMER_MS } from '@spinajs/util';

/** `options` of a connection entry. The whole object also goes to amqplib as socket options, so any Node socket or TLS option is allowed. */
export interface IAmqpClientOptions {
  prefetch: number;
  topicPrefix: string;
  vhost: string;
  emitRetries: number;
  emitRetryDelay: number;
  emitReconnectTimeout: number;
  maxReconnectDelay: number;
  [option: string]: unknown;
}

/** A connection entry after its check against the options schema of `AmqpQueueClient`: what the constructor takes. */
export interface IAmqpConnectionOptions extends IQueueConnectionOptions {
  host: string;
  reconnectDelay: number;
  receiptTimeout: number;
  retryDelay: number;
  shutdownTimeout: number;
  options: IAmqpClientOptions;
}

const UINT16_MAX = 65535;

const optionalText = { type: 'string' };

export const AMQP_CONNECTION_OPTIONS_SCHEMA = {
  type: 'object',
  description: 'One queue.connections entry served by AmqpQueueClient',
  required: ['name'],
  properties: {
    ...QUEUE_CONNECTION_KEYS,
    host: { type: 'string', minLength: 1, default: 'localhost', description: 'Host name, IP address, or amqp:// / amqps:// URL' },
    port: { type: 'integer', minimum: 1, maximum: UINT16_MAX, description: 'Used when the host has no port of its own. Unset: 5671 for an amqps URL, else 5672' },
    login: optionalText,
    password: optionalText,
    clientId: optionalText,
    reconnectDelay: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 5000, description: 'Milliseconds before the first reconnect attempt, doubled for each further one' },
    receiptTimeout: { type: 'integer', minimum: 1, maximum: MAX_TIMER_MS, default: 5000, description: 'Milliseconds one publish attempt waits for the broker ack, not counting the wait for a connection' },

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
        emitRetryDelay: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 200, description: 'Milliseconds before the first publish retry, doubled for each further one up to 30000' },
        emitReconnectTimeout: { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS, default: 60_000, description: 'Milliseconds one publish attempt waits for a lost connection; 0 waits without a limit' },
        maxReconnectDelay: { type: 'integer', minimum: 1, maximum: MAX_TIMER_MS, default: 60_000, description: 'Longest wait between two reconnect attempts. A value below reconnectDelay counts as reconnectDelay' },

        heartbeat: { type: 'integer', minimum: 0, maximum: UINT16_MAX, description: 'Seconds' },
        frameMax: { type: 'integer', minimum: 0 },
        locale: { type: 'string' },

        timeout: { type: 'integer', minimum: 0, description: 'Socket connect timeout in milliseconds' },
        noDelay: { type: 'boolean' },
        keepAlive: { type: 'boolean' },
        keepAliveDelay: { type: 'integer', minimum: 0 },
        clientProperties: { type: 'object' },
        credentials: { type: 'object', description: 'amqplib credentials, eg. credentials.external()' },

        passphrase: { type: 'string' },
        servername: { type: 'string' },
        rejectUnauthorized: { type: 'boolean' },
      },
    },
  },
};
