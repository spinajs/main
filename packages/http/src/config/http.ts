import { HTTP_PUBLIC_COOKIE_SECRET } from '../cookie.js';
import { defaultMiddlewares } from '../default-middlewares.js';
import { DEFAULT_FATAL_TEMPLATE, DEFAULT_MAINTENANCE_MESSAGE } from '../default-texts.js';
import { join, normalize, resolve } from 'path';
import os from 'os';

function cwd(...path : string[]) { 
  return join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), ...path);
}

function lib(...path: string[]) { 
  return join(cwd(), 'node_modules', '@spinajs', 'http', 'lib', ...path);
}

function dir(path: string) {
  return [
    resolve(normalize(join(lib(), path))),

    // one up if we run from app or build folder
    resolve(normalize(join(lib(), path))),
  ];
}


const http = {
  system: {
    dirs: {
      locales: [...dir('locales')],
      cli: [...dir('cli')],
    },
  },
  fs: {
    providers: [
      // formidable default file provider, incoming
      // files via  form are stored in os.tmpdir()
      {
        service: 'fsNative',
        name: '__file_upload_default_provider__',
        basePath: os.tmpdir(),
      },
      {
        service: 'fsNative',
        name: '__fs_http_response_templates__',
        basePath: lib('views', 'responses'),
      },
      {
        service: 'fsNative',
        name: '__fs_controller_cache__',

        // controllers cache alwas in running process cwd
        basePath: join(process.cwd(), '__cache__', '__controllers__'),
      },
    ],
  },

  validation: {
    strict: {
      // added to the shipped prefixes: @RateLimit options come from code and JSON config, and must not be coerced
      idPrefixes: ['http.rateLimit.'],
    },
  },

  http: {
    /**
     * Cookie defaults. This MUST live under `http.` - every consumer reads
     * `http.cookie.secret` ( responses, @FromCookie, the rbac session middleware ),
     * and the parser that makes signed cookies work is bound to it.
     *
     * Override the secret per app: this default is public, and signed cookies are
     * only as trustworthy as the key that signs them.
     */
    cookie: {
      secret: HTTP_PUBLIC_COOKIE_SECRET,
      options: {
        maxAge: 900000,
        httpOnly: true,
      },
    },
    upload: {
      middlewares: ['FileInfoMiddleware'],
    },
    ssl: {
      key: '',
      cert: '',
    },
    controllers: {
      route: {
        prefix: '',
      },
    },
    routes: {
      // see docs/http/14-route-middlewares.md#global-route-middlewares
      middlewares: [],
    },
    port: 1337,
    trustProxy: null,

    // [{ path: '/auth', limit: '16kb' }]: first prefix match wins, other paths keep the http.bodyParsers limits
    bodyLimits: [],
    bodyParsers: {},

    contractTesting: { enabled: false, mode: 'throw' },

    errors: {
      // The stack goes into an error body only outside production
      includeStack: false,
      // Own properties of an exception copied into its problem body; everything else is dropped
      includeFields: [],
      // { service: '<ErrorHandlerService class name>' } entries, see docs/http/11-error-handling.md
      handlers: [],
    },
    middlewares: defaultMiddlewares(),

    static: { enabled: true, order: 4.5 },
    etag: 'express',
    Static: [
      {
        Route: '/_static',
        Path: lib('static'),
      },
    ],

    csrf: { enabled: true, allowedOrigins: [], exempt: [], ambientCookies: [] },
    throttle: { enabled: false, ipv6Prefix: 64, rules: [] },
    maintenance: { enabled: false, retryAfter: 60, allow: [], message: DEFAULT_MAINTENANCE_MESSAGE },
    concurrency: { enabled: false, max: 500, retryAfter: 1 },
    deadline: { enabled: false, ms: 30000 },
    compression: { enabled: true, threshold: 1024, level: -1 },
    accessLog: { enabled: true },
    perf: { enabled: true },
    serverTiming: { enabled: true },
    slowRequest: { enabled: true, thresholdMs: 1000 },
    shutdownTimeout: 10000,
    bot: { enabled: false, header: 'x-bot-token', verifierHeader: 'x-bot-verifier', verifiers: [], checks: {} },

    // JSON and HTML ( HttpAcceptHeaders flags )
    AcceptHeaders: 1 | 2,
    FatalTemplate: DEFAULT_FATAL_TEMPLATE,
  },
};

export default http;
