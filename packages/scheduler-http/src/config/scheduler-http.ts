import { packageLibDir } from '@spinajs/util';

const schedulerHttp = {
  system: {
    dirs: {
      controllers: [packageLibDir('scheduler-http', 'controllers')],
    },
  },
  authz: {
    permissions: {
      'scheduler:read': { types: ['scheduler', 'tenant'], description: 'List schedules, runs and error groups, and follow their live events' },
      'scheduler:run': { types: ['scheduler', 'tenant'], description: 'Run a schedule now, cancel and retry runs' },
      'scheduler:manage': { types: ['scheduler', 'tenant'], description: 'Pause and resume schedules, change the status of error groups, prune' },
    },
    // Unread unless the app loads @spinajs/authz-rbac.
    rbac: {
      roles: {
        'admin.scheduler': {
          assignable: false,
          grants: ['scheduler:read', 'scheduler:run', 'scheduler:manage'],
        },
        // The config merge concatenates `extends` arrays, so this adds to the other `admin` fragments.
        admin: {
          extends: ['admin.scheduler'],
        },
      },
    },
  },
};

export default schedulerHttp;
