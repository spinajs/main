import { packageLibDirs } from '@spinajs/util';

// authz.http values equal the schema defaults (test/config-defaults.test.ts); rateLimit is left to the schema, which
// builds its defaults from AUTHZ_HTTP_RATE_LIMITS.
const authzHttp = {
  system: {
    dirs: {
      controllers: packageLibDirs('authz-http', 'controllers'),
    },
  },
  authz: {
    http: {
      services: [],
      explainRoute: { enabled: false, permission: 'authz:explain' },
      decisionsRoute: { enabled: false, permission: 'authz:replay' },
      links: { query: 'link', header: 'X-Authz-Link', cookie: null },
      access: { domain: 'root' },
      admin: { domain: 'root', basePath: 'authz' },
      events: { maxStreamsPerPrincipal: 5 },
      unguardedRoutes: 'warn',
      webhooks: [],
    },
  },
};

export default authzHttp;
