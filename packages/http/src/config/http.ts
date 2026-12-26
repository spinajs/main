import { HTTP_PUBLIC_COOKIE_SECRET } from '../cookie.js';
import { defaultMiddlewares } from '../default-middlewares.js';
import { join } from 'path';
import { packageLibDir, packageLibDirs } from '@spinajs/util';
import os from 'os';

const http = {
  system: {
    dirs: {
      locales: packageLibDirs('http', 'locales'),
      cli: packageLibDirs('http', 'cli'),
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
        basePath: packageLibDir('http', 'views/responses'),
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
    },
    // The empty prefix, the route middlewares, trustProxy, etag and throttle.ipv6Prefix equal the schema defaults. They stay
    // because other packages read them without loading the schema of this one.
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

    middlewares: defaultMiddlewares(),

    etag: 'express',
    Static: [
      {
        Route: '/_static',
        Path: packageLibDir('http', 'static'),
      },
    ],

    throttle: { ipv6Prefix: 64 },
  },
};

export default http;
