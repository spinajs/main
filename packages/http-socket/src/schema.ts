import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

// setTimeout runs a longer delay after 1 ms
const MAX_TIMER_MS = 2 ** 31 - 1;

const positive = { type: 'number', exclusiveMinimum: 0 };
const positiveInteger = { type: 'integer', exclusiveMinimum: 0 };
const nonNegative = { type: 'number', minimum: 0 };
const timerMs = { ...positive, maximum: MAX_TIMER_MS };

/**
 * coerceTypes reads null and false as 0, which turns revalidation, the drain or recovery off, and true as 1 ms.
 * `if` sees the raw value before `properties` coerces it; `enum`, unlike `type`, coerces nothing. allOf keeps
 * the guards of one object apart, where spreading them would keep only the last.
 */
const neitherNullNorBoolean = (...keys: string[]) => ({
  allOf: keys.map((key) => ({ if: { properties: { [key]: { enum: [null, true, false] } }, required: [key] }, then: { properties: { [key]: false } } })),
});

// parseDuration's grammar (durable/src/duration.ts), units case-insensitive; the lookahead refuses a zero amount
const DURATION = { type: 'string', pattern: '^\\s*(?=\\d*\\.?\\d*[1-9])\\d+(\\.\\d+)?\\s*([mM][sS]|[sSmMhHdDwW])\\s*$' };

export const SOCKET_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/http-socket.configuration.schema.json',
  $configurationModule: 'http.socket',
  description: 'Socket server configuration (http.socket.*)',
  type: 'object',
  ...neitherNullNorBoolean('drainMs', 'pingInterval', 'pingTimeout', 'shutdownRetryAfterMs'),
  properties: {
    path: { type: 'string', minLength: 1, default: '/socket.io' },
    cors: { type: 'object', default: {}, properties: { origins: { type: 'array', items: { type: 'string', minLength: 1 }, default: [] } } },
    pingInterval: { ...positiveInteger, maximum: MAX_TIMER_MS, default: 25_000 },
    pingTimeout: { ...positiveInteger, maximum: MAX_TIMER_MS, default: 20_000 },
    drainMs: { ...nonNegative, maximum: MAX_TIMER_MS, default: 5_000 },
    shutdownRetryAfterMs: { ...positive, default: 5_000 },
    rate: { type: 'object', default: {}, properties: { perSecond: { ...positive, default: 50 }, burst: { ...positive, default: 100 } } },
    maxPayloadBytes: { ...positiveInteger, default: 1024 * 1024 },
    maxInFlightPerConnection: { ...positiveInteger, default: 32 },
    // a cap below the burst would drop events the rate limit lets through
    maxInFlightEventsPerConnection: { ...positiveInteger, minimum: { $data: '1/rate/burst' }, default: 128 },
    // `enum`: `type: 'boolean'` would coerce 'true', 1 and null
    auth: { type: 'object', default: {}, properties: { required: { enum: [true, false], default: false }, revalidateMs: { ...nonNegative, default: 60_000 } }, ...neitherNullNorBoolean('revalidateMs') },
    recovery: { type: 'object', default: {}, properties: { maxDisconnectionMs: { ...nonNegative, default: 120_000 } }, ...neitherNullNorBoolean('maxDisconnectionMs') },
    idempotency: {
      type: 'object',
      default: {},
      properties: {
        // null binds sockets to the store of IdempotencyService
        service: { type: ['string', 'null'], minLength: 1, default: 'MemoryIdempotencyStore' },
        ttlMs: { ...timerMs, default: 600_000 },
        maxEntries: { ...positiveInteger, default: 100_000 },
        // absent: idempotency.lease
        lease: { anyOf: [positive, DURATION] },
      },
      ...neitherNullNorBoolean('ttlMs', 'maxEntries', 'lease'),
    },
    transports: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['websocket', 'polling'] }, default: ['websocket', 'polling'] },
    hooks: { type: 'object', default: {}, properties: { connectTimeoutMs: { ...timerMs, default: 10_000 } }, ...neitherNullNorBoolean('connectTimeoutMs') },
    ordering: { type: 'object', default: {}, properties: { abortGraceMs: { ...timerMs, default: 30_000 } }, ...neitherNullNorBoolean('abortGraceMs') },
    access: { type: 'object', default: {}, properties: { default: { enum: ['allow', 'deny'], default: 'deny' } } },
    streams: {
      type: 'object',
      default: {},
      properties: { maxCredits: { ...positiveInteger, default: 64 }, maxPerConnection: { ...positiveInteger, default: 8 }, stallTimeoutMs: { ...positiveInteger, maximum: MAX_TIMER_MS, default: 60_000 } },
    },
  },
};

registerConfigurationSchemaAtImport(SOCKET_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class SocketConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(SOCKET_CONFIGURATION_SCHEMA);
  }
}
