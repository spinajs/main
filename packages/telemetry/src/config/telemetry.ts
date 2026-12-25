import { packageLibDir } from '@spinajs/util';

const config = {
  system: {
    dirs: {
      controllers: [packageLibDir('telemetry', 'controllers')],
    },
  },

  authz: {
    permissions: {
      'telemetry:read': { description: 'Read the telemetry endpoints: /metrics, /telemetry/stats, timeline, routes and perf, and the detail of /telemetry/health and /telemetry/ready' },
    },
    // Unread unless the app loads @spinajs/authz-rbac.
    rbac: {
      roles: {
        telemetry: { description: 'Scrapes and reads telemetry', grants: ['telemetry:read'] },
      },
      serviceRoles: { 'service:telemetry': ['telemetry'] },
    },
  },
};

export default config;
