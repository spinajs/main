const SOURCE_NAME = '^[a-z0-9][a-z0-9_.-]{0,62}$';
// fetch rejects a bad header with a TypeError that quotes the value, so the schema refuses it first.
const HEADER_NAME = "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$";
// A header value may be a web address, but no other proto:// string: that is a secret nobody loaded.
const HEADER_VALUE = '^(?!(?!https?://)[a-zA-Z0-9-]+://)[^\\u0000-\\u001f\\u007f]*$';

export const DEFAULT_LIST_SOURCE = {
  name: 'disposable-email-domains',
  kind: 'block',
  format: 'lines',
  url: 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf',
};

export const EMAIL_VERIFICATION_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/email-verification.configuration.schema.json',
  $configurationModule: 'emailVerification',
  description: 'Email domain verification (emailVerification)',
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean', default: false },
    store: { type: 'string', minLength: 1, default: 'MemoryEmailVerificationStore' },
    verifiers: {
      type: 'array',
      minItems: 1,
      default: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }],
      items: { type: 'object', required: ['service'], properties: { service: { type: 'string', minLength: 1 } } },
    },
    timeoutMs: { type: 'integer', minimum: 1, default: 3000 },
    onError: { enum: ['allow', 'refuse'], default: 'allow' },
    refuseCode: { type: 'string', pattern: '^[a-z0-9][a-z0-9_.-]{0,58}$', default: 'email_domain_refused' },
    lru: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: { maxEntries: { type: 'integer', minimum: 0, default: 10000 }, ttlSeconds: { type: 'integer', minimum: 0, default: 300 } },
    },
    lists: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        refreshSeconds: { type: 'integer', minimum: 1, default: 30 },
        minKeepRatio: { type: 'number', minimum: 0, maximum: 1, default: 0.5 },
        sources: {
          type: 'array',
          default: [DEFAULT_LIST_SOURCE],
          uniqueItemProperties: ['name'],
          items: {
            type: 'object',
            required: ['name', 'url', 'kind'],
            additionalProperties: false,
            properties: {
              name: { type: 'string', pattern: SOURCE_NAME, not: { const: 'admin' } },
              url: { type: 'string', pattern: '^https://' },
              kind: { enum: ['block', 'allow', 'block-mx'] },
              format: { enum: ['lines', 'json'], default: 'lines' },
            },
          },
        },
      },
    },
    dns: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        servers: { type: 'array', default: [], items: { type: 'string', minLength: 1 } },
        timeoutMs: { type: 'integer', minimum: 1, default: 1500 },
        tries: { type: 'integer', minimum: 1, default: 2 },
        ttl: {
          type: 'object',
          default: {},
          additionalProperties: false,
          properties: { positive: { type: 'integer', minimum: 0, default: 86400 }, negative: { type: 'integer', minimum: 0, default: 3600 } },
        },
      },
    },
    rdap: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        bootstrapUrl: { type: 'string', pattern: '^https://', default: 'https://data.iana.org/rdap/dns.json' },
        requestTimeoutMs: { type: 'integer', minimum: 1, default: 2000 },
        minAgeDays: { type: 'integer', minimum: 0, default: 7 },
        maxLookups: { type: 'integer', minimum: 1, default: 4 },
        rateLimitedTtlSeconds: { type: 'integer', minimum: 0, default: 3600 },
        ttl: {
          type: 'object',
          default: {},
          additionalProperties: false,
          properties: { positive: { type: 'integer', minimum: 0, default: 2592000 }, negative: { type: 'integer', minimum: 0, default: 3600 } },
        },
      },
    },
    http: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        providers: {
          type: 'array',
          default: [],
          uniqueItemProperties: ['name'],
          items: {
            type: 'object',
            required: ['name', 'url', 'resultPath'],
            additionalProperties: false,
            properties: {
              name: { type: 'string', pattern: SOURCE_NAME },
              url: { type: 'string', pattern: '^https://\\S*\\{domain\\}' },
              headers: {
                type: 'object',
                default: {},
                propertyNames: { pattern: HEADER_NAME },
                additionalProperties: { type: 'string', pattern: HEADER_VALUE },
              },
              resultPath: { type: 'string', minLength: 1 },
              refuseWhen: { type: 'array', minItems: 1, default: [true], items: { not: { anyOf: [{ type: 'object' }, { type: 'array' }] } } },
              reason: { type: 'string', pattern: '^[a-z0-9_]{1,64}$', default: 'refused_by_provider' },
              ttlSeconds: { type: 'integer', minimum: 0, default: 86400 },
            },
          },
        },
      },
    },
    orm: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        connection: { not: {}, description: "Removed in 4.0: name the connection in db.Aliases, { 'email-verification-connection': 'main' }." },
        cleanupIntervalMs: { type: 'integer', minimum: 1000, default: 600000 },
      },
    },
    redis: {
      description: 'ioredis options, passed to the client as they are.',
      type: 'object',
      default: {},
      properties: {
        // The patterns also refuse a secret that could not be read: it stays here as its `proto://` text.
        url: { type: 'string', pattern: '^rediss?://', description: 'redis:// or rediss:// for TLS; what it names wins over the option of the same name' },
        password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } },
        keyPrefix: { type: 'string', default: 'ev:' },
      },
    },
    dynamodb: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        table: { type: 'string', minLength: 3, default: 'email-verification' },
        config: { type: 'object', default: {} },
        createTable: { type: 'boolean', default: true },
      },
    },
  },
};
