import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { BOT_CONFIGURATION_SCHEMA } from '../bot/schema.js';

const nonEmpty = { type: 'string', minLength: 1 };

// Scheme, host and optional port; no path, query, credentials, wildcard, backslash or space. parseOrigin still normalises
// the entry (case, default port) and refuses what a pattern cannot judge (a port above 65535, a broken IPv6 literal).
const ORIGIN_PATTERN = '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#*@\\\\\\s]+/?$';

// anyOf with const null first: as a type union Ajv warns, and coerceTypes would turn null into '' or false.
const headerList = { anyOf: [{ type: 'array', items: { type: 'string' } }, { const: null }, { type: 'string' }] };
const positiveInteger = { type: 'integer', minimum: 1 };

export const HTTP_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/http.configuration.schema.json',
  $configurationModule: 'http',
  description: 'HTTP server configuration (http.*)',
  type: 'object',
  properties: {
    // The numeric branch checks the text before the integer coercion: coerceTypes alone turns ' ' into 0 and true into 1.
    // A plain number passes too: type 'string' coerces 8080 to '8080', and type 'integer' turns it back into 8080.
    // null stays a free port, as Node's listen(null) gives.
    port: {
      anyOf: [
        { const: null },
        { type: 'string', pattern: '[/\\\\]' },
        { allOf: [{ type: 'string', pattern: '^\\s*[0-9]+\\s*$' }, { type: 'integer', minimum: 0, maximum: 65535 }] },
      ],
      description: 'Port start() listens on (0 picks a free one), or a named pipe or Unix socket path, which must hold / or \\.',
    },
    host: { ...nonEmpty, description: 'Address start() listens on, eg. 127.0.0.1 for loopback only. Not set: every interface.' },
    cookie: {
      type: 'object',
      properties: {
        // The public default ships in the package config, so there is no schema default; absence is refused by the session code.
        secret: { ...nonEmpty, not: { pattern: '^[a-zA-Z0-9-]+://' }, description: 'Signs cookies. The shipped value is public: set your own.' },
      },
    },
    // Not a type union: with coerceTypes, 0 (trust no proxy) would become null. The string branch refuses a string that is
    // only a number, because coerceTypes would otherwise turn -1 or 1.5 into the string "-1" and accept it.
    trustProxy: {
      anyOf: [
        { type: 'array', items: { type: 'string', minLength: 1 } },
        { type: 'integer', minimum: 0, nullable: true },
        { type: 'string', pattern: '^(?![+-]?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$)' },
      ],
      default: null,
      description:
        'Proxies in front of the app whose X-Forwarded-For counts (RealIp, and authn ClientIp when authn.http.trustProxy is null): a hop count, or addresses, CIDRs and the names loopback, linklocal and uniquelocal (an array, or a comma-separated string). null or 0: no proxy. true coerces to one hop and false to none, never to trust-all. The first X-Forwarded-Proto and -Host value from a trusted proxy counts too, so that proxy must overwrite both headers.',
    },
    cors: {
      anyOf: [
        {
          type: 'object',
          properties: {
            origins: { type: ['array', 'null'], items: { anyOf: [{ const: '*' }, { type: 'string', pattern: ORIGIN_PATTERN }] } },
            exposedHeaders: headerList,
            allowedHeaders: headerList,
          },
        },
        { const: null },
        { type: 'boolean' },
      ],
      description: 'Absent or falsy: no CORS middleware. Origins are listed as scheme://host[:port] or the one entry *.',
    },
    bodyLimits: {
      type: 'array',
      default: [],
      description:
        'Per-path request body limits, applied before http.middlewares. The first rule whose path prefix (on a segment boundary, matched against the path the client requests) matches wins; other paths keep the 5mb default.',
      items: {
        type: 'object',
        required: ['path', 'limit'],
        properties: {
          path: nonEmpty,
          limit: { type: 'string', pattern: '^\\s*\\d+(\\.\\d+)?\\s*([bB]|[kKmMgG][bB])?\\s*$' },
        },
      },
    },
    errors: {
      type: 'object',
      default: {},
      properties: {
        handlers: {
          type: 'array',
          default: [],
          description: 'App-wide route error handlers ( ErrorHandlerService names ), run after the route and controller @OnError handlers, in this order.',
          items: { type: 'object', required: ['service'], properties: { service: nonEmpty } },
        },
      },
    },
    csrf: {
      type: 'object',
      default: {},
      description: 'CsrfGuard: an unsafe request that carries Origin, Sec-Fetch-Site or an ambient cookie must come from the own origin or an allowed one.',
      properties: {
        // Not `type: 'boolean'`: coerceTypes would turn a null into false and switch the guard off.
        enabled: { enum: [true, false], default: true },
        allowedOrigins: { type: 'array', default: [], items: { type: 'string', pattern: ORIGIN_PATTERN }, description: 'Besides the own origin, which is always allowed.' },
        exempt: {
          type: 'array',
          default: [],
          items: { type: 'string', pattern: '^/' },
          description: 'Route paths never checked, after http.controllers.route.prefix, matched as the router matches routes (:params allowed). Prefer @CsrfExempt() on routes you own.',
        },
        ambientCookies: { type: 'array', default: [], items: nonEmpty, description: 'Cookies browsers attach on their own: a request carrying one is checked even without Origin and Sec-Fetch-Site.' },
      },
    },
    throttle: {
      type: 'object',
      default: {},
      description: 'Per-ip, per-route rate limiting (ThrottleMiddleware). Off by default: the authn throttle is the real login limiter.',
      properties: {
        enabled: { type: 'boolean', default: false },
        ipv6Prefix: { type: 'integer', minimum: 16, maximum: 128, default: 64, description: 'An IPv6 client is counted per prefix of this many bits, so its addresses share one window; IPv4 is counted whole.' },
        rules: {
          type: 'array',
          default: [],
          description: 'The first rule whose path prefix (on a segment boundary) and methods match wins.',
          items: {
            type: 'object',
            required: ['path', 'limit', 'windowSeconds'],
            properties: {
              path: nonEmpty,
              methods: { type: 'array', items: nonEmpty },
              limit: positiveInteger,
              windowSeconds: positiveInteger,
            },
          },
        },
      },
    },
    bot: BOT_CONFIGURATION_SCHEMA,
  },
};

registerConfigurationSchemaAtImport(HTTP_CONFIGURATION_SCHEMA);
