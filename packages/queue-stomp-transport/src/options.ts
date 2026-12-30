import type { IQueueConnectionOptions } from '@spinajs/queue';
import type Stomp from '@stomp/stompjs';

/** The transport keys of a connection's `options`, which also takes every `stompjs` `StompConfig` key. */
export interface IStompTransportOptions {
  clientIdSuffix?: string;
  receiptTimeout: number;
  emitReconnectTimeout: number;
  emitRetries: number;
  emitRetryDelay: number;
  maxReconnectDelay: number;
  prefetch: number;
  virtualTopics: boolean;
  webSocketFactory?: (() => Stomp.IStompSocket) | null;
}

/** A connection entry after its check against the options schemas of the client class, defaults included. */
export interface IStompConnectionOptions extends IQueueConnectionOptions {
  host: string;
  reconnectDelay: number;
  heartbeatIncoming: number;
  heartbeatOutgoing: number;
  connectionTimeout: number;
  retryDelay: number;
  debug: boolean;
  options: IStompTransportOptions;
}

// setTimeout fires at once past 2^31 - 1 ms
const MAX_TIMER_MS = 2 ** 31 - 1;
const interval = { type: 'integer', minimum: 0, maximum: MAX_TIMER_MS };
const timeout = { type: 'integer', minimum: 1, maximum: MAX_TIMER_MS };
const optionalText = { type: 'string' };

/** What `StompConnection` reads of an entry. */
export const CONNECTION_OPTIONS_SCHEMA = {
  type: 'object',
  required: ['name', 'host'],
  properties: {
    name: { type: 'string', minLength: 1 },
    host: { type: 'string', minLength: 1, description: 'WebSocket URL of the broker' },
    login: optionalText,
    password: optionalText,
    clientId: optionalText,
    credentialProvider: { ...optionalText, description: 'DI name of an IQueueCredentialsProvider' },
    reconnectDelay: { ...interval, default: 5000, description: 'Base delay of the reconnect backoff; 0 turns reconnect off' },
    // ActiveMQ answers heartbeats over WebSocket; RabbitMQ Web-STOMP does not and needs 0 for both
    heartbeatIncoming: { ...interval, default: 4000, description: '0 turns it off' },
    heartbeatOutgoing: { ...interval, default: 4000, description: '0 turns it off' },
    connectionTimeout: { ...interval, default: 10000, description: '0 turns it off' },
    debug: { type: 'boolean', default: false, description: 'Logs stompjs frames at debug instead of trace' },

    // keys of IQueueConnectionOptions this transport does not use
    port: { type: 'integer' },
    queue: optionalText,

    options: {
      type: 'object',
      default: {},
      properties: {
        clientIdSuffix: { ...optionalText, description: 'Unset: the environment variable QUEUE_INSTANCE_ID' },
        maxReconnectDelay: { ...timeout, default: 60000, description: 'A value below reconnectDelay counts as reconnectDelay' },

        // stompjs keys; the first four win over the entry's own, so they have no default here
        reconnectDelay: interval,
        heartbeatIncoming: interval,
        heartbeatOutgoing: interval,
        connectionTimeout: interval,
        maxWebSocketChunkSize: { type: 'integer', minimum: 1 },
        splitLargeFrames: { type: 'boolean' },
        forceBinaryWSFrames: { type: 'boolean' },
        appendMissingNULLonIncoming: { type: 'boolean' },
        logRawCommunication: { type: 'boolean' },
        discardWebsocketOnCommFailure: { type: 'boolean' },
      },
    },
  },
};

/** What `StompQueueClient` and `QueueClient` read on top of it. */
export const MESSAGING_OPTIONS_SCHEMA = {
  type: 'object',
  properties: {
    defaultQueueChannel: optionalText,
    defaultTopicChannel: optionalText,
    defaultQueueDeadLetterChannel: optionalText,
    retryDelay: { type: 'integer', minimum: 0, default: 0, description: 'Base delay of job retries' },
    receiptTimeout: { ...timeout, description: 'Unset: options.receiptTimeout' },

    options: {
      type: 'object',
      default: {},
      properties: {
        receiptTimeout: { ...timeout, default: 5000 },
        emitReconnectTimeout: { ...interval, default: 60000, description: '0 waits without a limit' },
        emitRetries: { type: 'integer', minimum: 0, default: 3 },
        emitRetryDelay: { ...interval, default: 200, description: 'Milliseconds before the first publish retry, doubled for each further one up to 30000' },
        prefetch: { type: 'integer', minimum: 1, default: 1 },
        virtualTopics: { type: 'boolean', default: false },
      },
    },
  },
};
