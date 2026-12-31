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
};

export default usersHttp;
