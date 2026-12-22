import { packageLibDirs } from '@spinajs/configuration';

const configurationHttp = {
  system: {
    dirs: {
      controllers: packageLibDirs('@spinajs/configuration-http', 'controllers'),
    },
  },
  authz: {
    // Config values can hold secrets: read and update carry field sets, so a grant can hide `Value`.
    permissions: {
      'configuration:read': { fields: true, list: true },
      'configuration:update': { fields: true },
      'configuration:manage': {},
    },
    rbac: {
      roles: {
        'admin.configuration': {
          assignable: false,
          grants: ['configuration:read', 'configuration:update', 'configuration:manage'],
        },
        // The config merge concatenates `extends` arrays, so this adds to the other `admin` fragments.
        admin: {
          extends: ['admin.configuration'],
        },
      },
    },
  },
};

export default configurationHttp;
