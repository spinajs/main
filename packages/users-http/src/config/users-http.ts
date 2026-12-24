import { packageLibDir } from '@spinajs/util';

const usersHttp = {
  system: {
    dirs: {
      controllers: [packageLibDir('users-http', 'controllers'), packageLibDir('users-http', 'admin/controllers')],
    },
  },
  authz: {
    // The admin record routes; read and update carry field sets so a grant can narrow them.
    permissions: {
      'users:read': { fields: true },
      'users:create': {},
      'users:update': { fields: true },
      'users:delete': {},
    },
  },
  users: {
    http: {
      // see docs/users-http/12-rate-limits.md
      rateLimit: {
        create: { limit: 30, windowSeconds: 600, by: 'principal' },
        security: { limit: 60, windowSeconds: 600, by: 'principal' },
        list: { limit: 120, windowSeconds: 60, by: 'principal' },
        metadata: { limit: 60, windowSeconds: 60, by: 'principal' },
      },
    },
  },
};

export default usersHttp;
