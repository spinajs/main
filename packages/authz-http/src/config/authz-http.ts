import { packageLibDirs } from '@spinajs/util';

// authz.http values equal the schema defaults (test/config-defaults.test.ts); rateLimit is left to the schema, which
// builds its defaults from AUTHZ_HTTP_RATE_LIMITS.
const authzHttp = {
  system: {
    dirs: {
      controllers: packageLibDirs('authz-http', 'controllers'),
    },
  },
};

export default authzHttp;
