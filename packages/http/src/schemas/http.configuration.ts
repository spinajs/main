import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { BOT_CONFIGURATION_SCHEMA } from '../bot/schema.js';
import { DEFAULT_FATAL_TEMPLATE, DEFAULT_MAINTENANCE_MESSAGE } from '../default-texts.js';

const nonEmpty = { type: 'string', minLength: 1 };

// Scheme, host and optional port; no path, query, credentials, wildcard, backslash or space. parseOrigin still normalises
// the entry (case, default port) and refuses what a pattern cannot judge (a port above 65535, a broken IPv6 literal).
const ORIGIN_PATTERN = '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#*@\\\\\\s]+/?$';

// anyOf with const null first: as a type union Ajv warns, and coerceTypes would turn null into '' or false.
const headerList = { anyOf: [{ type: 'array', items: { type: 'string' } }, { const: null }, { type: 'string' }] };
const positiveInteger = { type: 'integer', minimum: 1 };
const bodySize = { type: 'string', pattern: '^\\s*\\d+(\\.\\d+)?\\s*([bB]|[kKmMgG][bB])?\\s*$' };
// Not `type: 'boolean'`: coerceTypes would turn a null into false and switch the middleware off.
const onByDefault = { enum: [true, false], default: true };
const middlewareSwitch = (description: string) => ({ type: 'object', default: {}, description, properties: { enabled: onByDefault } });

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
      default: {},
      properties: {
        // The public default ships in the package config, so there is no schema default; absence is refused by the session code.
        secret: { ...nonEmpty, not: { pattern: '^[a-zA-Z0-9-]+://' }, description: 'Signs cookies. The shipped value is public: set your own.' },
        options: {
          type: 'object',
          default: {},
          description: 'Express cookie options of every cookie a response sets; a cookie\'s own options win.',
          properties: { maxAge: { type: 'integer', minimum: 0, default: 900000 }, httpOnly: { enum: [true, false], default: true } },
        },
      },
    },
    middlewares: {
      type: 'array',
      default: [],
      description: 'Raw Express handlers mounted before the server middlewares. The package config ships defaultMiddlewares() (helmet).',
    },
    upload: {
      type: 'object',
      default: {},
      properties: {
        // No item schema: a class entry is a function, which no JSON schema type accepts. Entries are checked at boot.
        middlewares: {
          type: 'array',
          default: ['FileInfoMiddleware'],
          description: 'FileUploadMiddleware entries run on every uploaded file: a name, a class, or { service, options }.',
        },
      },
    },
    ssl: {
      type: 'object',
      default: {},
      description: 'Key and certificate files read when https is true.',
      properties: { key: { type: 'string', default: '' }, cert: { type: 'string', default: '' } },
    },
    controllers: {
      type: 'object',
      default: {},
      properties: {
        route: {
          type: 'object',
          default: {},
          properties: { prefix: { type: 'string', default: '', description: 'Path prefix put before every controller route.' } },
        },
      },
    },
    AcceptHeaders: {
      type: 'integer',
      minimum: 0,
      maximum: 127,
      default: 3,
      description: 'HttpAcceptHeaders flags of the reply formats served: 1 JSON, 2 HTML, 4 XML, 8 text, 16 image, 32 PDF, 64 other.',
    },
    FatalTemplate: { type: 'string', default: DEFAULT_FATAL_TEMPLATE, description: 'HTML of the last-resort 500 page; {ticket} is replaced by the error ticket.' },
    shutdownTimeout: {
      type: 'integer',
      minimum: 0,
      default: 10000,
      description: 'Milliseconds a graceful shutdown waits for in-flight requests before it closes their connections.',
    },
    compression: {
      type: 'object',
      default: {},
      description: 'The Compression server middleware (gzip/brotli, Order 0).',
      properties: {
        enabled: onByDefault,
        threshold: { anyOf: [{ type: 'integer', minimum: 0 }, bodySize], default: 1024, description: 'Bodies smaller than this are sent uncompressed.' },
        level: { type: 'integer', minimum: -1, maximum: 9, default: -1, description: 'zlib level; -1 is the zlib default.' },
      },
    },
    accessLog: middlewareSwitch('The AccessLog server middleware: one log line per request on the http.access logger.'),
    perf: middlewareSwitch('The PerfRollup server middleware.'),
    serverTiming: middlewareSwitch('The ServerTiming server middleware: the Server-Timing header.'),
    slowRequest: {
      type: 'object',
      default: {},
      description: 'SlowRequestWarning: a warning for a request that took longer than thresholdMs.',
      properties: {
        enabled: onByDefault,
        thresholdMs: { type: 'integer', minimum: 0, default: 1000, description: '@SlowThreshold(ms) replaces it on a route.' },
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
        'Proxies in front of the app whose X-Forwarded-For counts (RealIp, the client address of every limiter; with @spinajs/authn-http a set authn.http.trustProxy wins): a hop count, or addresses, CIDRs and the names loopback, linklocal and uniquelocal (an array, or a comma-separated string). null or 0: no proxy. true coerces to one hop and false to none, never to trust-all. The first X-Forwarded-Proto and -Host value from a trusted proxy counts too, so that proxy must overwrite both headers.',
    },
    cors: {
      anyOf: [
        {
          type: 'object',
          properties: {
            origins: { type: ['array', 'null'], items: { anyOf: [{ const: '*' }, { type: 'string', pattern: ORIGIN_PATTERN }] } },
            exposedHeaders: headerList,
            allowedHeaders: headerList,
            allowRoutePolicies: { type: 'boolean', description: 'false: @Cors route policies are ignored. Default true.' },
          },
        },
        { const: null },
        { type: 'boolean' },
      ],
      description: 'Absent or falsy: only routes marked @Cors get CORS headers. Origins are listed as scheme://host[:port] or the one entry *.',
    },
    bodyLimits: {
      type: 'array',
      default: [],
      description:
        'Per-path request body limits, applied by BodyLimits (Order 3.4) just before the body parsers. The first rule whose path prefix (on a segment boundary, matched against the path the client requests) matches wins; other paths keep the http.bodyParsers limits.',
      items: {
        type: 'object',
        required: ['path', 'limit'],
        properties: {
          path: nonEmpty,
          limit: bodySize,
        },
      },
    },
    bodyParsers: {
      type: 'object',
      default: {},
      // propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key silently
      propertyNames: { enum: ['json', 'urlencoded', 'text', 'cookies'] },
      description:
        'The built-in parser server middlewares: json (JsonBodyParser, limit 5mb), urlencoded (UrlencodedBodyParser), text (TextBodyParser, XML types, limit 5mb), all at Order 3.5, and cookies (CookieParserMiddleware, Order 0.5, signed with http.cookie.secret). Each takes enabled (default true) and the options of its express or cookie-parser function.',
      properties: Object.fromEntries(
        ['json', 'urlencoded', 'text', 'cookies'].map((kind) => [kind, { type: 'object', properties: { enabled: { enum: [true, false] }, limit: { anyOf: [{ type: 'integer', minimum: 0 }, bodySize] } } }]),
      ),
    },
    static: {
      type: 'object',
      default: {},
      propertyNames: { enum: ['enabled', 'order'] },
      properties: {
        enabled: { enum: [true, false], default: true, description: 'false: the StaticFiles server middleware serves no http.Static entry.' },
        order: {
          type: 'number',
          default: 4.5,
          description: 'The Order of the StaticFiles server middleware, which serves every http.Static entry: after CsrfGuard (4), before authentication (5). A number above every other Order places it last.',
        },
      },
    },
    export: {
      type: 'object',
      default: {},
      propertyNames: { enum: ['maxRows'] },
      properties: {
        maxRows: { type: 'integer', minimum: 1, default: 10000, description: 'Most rows one export of a route with @ExportRequest() may hold. The handler gets the number and must refuse a larger export itself. @ExportRequest({ maxRows }) overrides it.' },
      },
    },
    etag: {
      enum: ['express', 'weak', 'strong', false],
      default: 'express',
      description:
        "The ETag Express puts on replies: 'express' keeps Express's own setting, a weak ETag on res.send and res.sendFile replies; 'weak' and 'strong' set it; false sends none, from static entries without Options.etag either. An ETag a middleware set itself is kept with every value, and a matching If-None-Match is answered 304.",
    },
    Static: {
      type: 'array',
      default: [],
      description: 'Static directories served by the StaticFiles server middleware, each at its own Route. Packages and the app each add entries: the lists concatenate.',
      items: {
        type: 'object',
        required: ['Path'],
        // Enabled has no value schema: validating it would read a ConfigVar at load, which caches it; isMounted() checks it at mount
        propertyNames: { enum: ['Route', 'Path', 'Options', 'Enabled'] },
        properties: {
          Route: { type: 'string', pattern: '^/', default: '/static' },
          Path: nonEmpty,
          Options: {
            type: 'object',
            description: 'express.static (serve-static) options of this directory.',
            propertyNames: { enum: ['maxAge', 'immutable', 'dotfiles', 'etag', 'lastModified', 'index', 'extensions', 'fallthrough', 'redirect', 'acceptRanges', 'cacheControl'] },
            properties: {
              maxAge: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', minLength: 1 }] },
              immutable: { enum: [true, false] },
              dotfiles: { enum: ['allow', 'deny', 'ignore'] },
              etag: { enum: [true, false] },
              lastModified: { enum: [true, false] },
              index: { anyOf: [{ const: false }, nonEmpty, { type: 'array', items: nonEmpty }] },
              extensions: { anyOf: [{ const: false }, { type: 'array', items: nonEmpty }] },
              fallthrough: { enum: [true, false] },
              redirect: { enum: [true, false] },
              acceptRanges: { enum: [true, false] },
              cacheControl: { enum: [true, false] },
            },
          },
        },
      },
    },
    contractTesting: {
      type: 'object',
      default: {},
      description: 'Test mode: validates response bodies against the schemas of a registered contract validator (createTestApp contractTesting). Leave off in production.',
      properties: {
        enabled: { enum: [true, false], default: false },
        mode: { enum: ['throw', 'log'], default: 'throw', description: 'throw: a body that breaks its schema answers 500; log: it is only recorded.' },
      },
    },
    errors: {
      type: 'object',
      default: {},
      properties: {
        includeStack: { type: 'boolean', default: false, description: 'Adds the exception stack to error bodies. Ignored when configuration.isProduction is set.' },
        includeFields: {
          type: 'array',
          default: [],
          description: 'Own enumerable properties of an exception copied into its application/problem+json body as extension members. Names the body already defines are ignored.',
          items: nonEmpty,
        },
        handlers: {
          type: 'array',
          default: [],
          description: 'App-wide route error handlers ( ErrorHandlerService names ), run after the route and controller @OnError handlers, in this order.',
          items: { type: 'object', required: ['service'], properties: { service: nonEmpty } },
        },
      },
    },
    routes: {
      type: 'object',
      default: {},
      properties: {
        // No item schema: a class entry is a function, which no JSON schema type accepts. Entries are checked at boot.
        middlewares: {
          type: 'array',
          default: [],
          description:
            'Route middlewares mounted on every route, before the controller and route @Middleware ones: a RouteMiddleware name, a RouteMiddleware class, or { service, options } with constructor options.',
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
      // The app validator removes additional properties instead of refusing them; a typo must fail the boot.
      propertyNames: { enum: ['enabled', 'ipv6Prefix', 'rules'] },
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
              limit: { type: 'integer', minimum: 0, description: 'Requests per window; 0 refuses every request the rule covers.' },
              windowSeconds: positiveInteger,
              headers: { type: 'boolean', description: 'true: send X-RateLimit-* headers on every request the rule counts, the 429 included. Default false: the 429 carries only Retry-After.' },
            },
          },
        },
      },
    },
    maintenance: {
      type: 'object',
      default: {},
      description: 'MaintenanceMode: answers 503 with Retry-After to every request but the allowed paths. MaintenanceMode.enable() and disable() switch it at runtime.',
      properties: {
        enabled: { type: 'boolean', default: false },
        retryAfter: { type: 'integer', minimum: 0, default: 60, description: 'Seconds sent in Retry-After.' },
        allow: { type: 'array', default: [], items: { type: 'string', pattern: '^/' }, description: 'Path prefixes answered as usual, on a segment boundary, case-insensitively (health checks, an admin API).' },
        message: { ...nonEmpty, default: DEFAULT_MAINTENANCE_MESSAGE, description: 'The error message of the 503 body.' },
      },
    },
    concurrency: {
      type: 'object',
      default: {},
      description: 'ConcurrencyLimit: load shedding. A request over max requests served at once by this process is answered 503 with Retry-After.',
      properties: {
        enabled: { type: 'boolean', default: false },
        max: { type: 'integer', minimum: 1, default: 500, description: 'Requests served at once.' },
        retryAfter: { type: 'integer', minimum: 0, default: 1, description: 'Seconds sent in Retry-After.' },
      },
    },
    deadline: {
      type: 'object',
      default: {},
      description: 'RequestDeadline: a deadline for every request. When it passes, req.storage.signal aborts and a request nothing was sent for yet is answered 504.',
      properties: {
        enabled: { type: 'boolean', default: false },
        ms: { type: 'integer', minimum: 1, default: 30000, description: 'Milliseconds a request may take. @Deadline(ms) on a route can only shorten it.' },
      },
    },
    bot: BOT_CONFIGURATION_SCHEMA,
  },
};

registerConfigurationSchemaAtImport(HTTP_CONFIGURATION_SCHEMA);
