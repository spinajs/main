import { packageLibDir } from '@spinajs/util';

const teamsHttp = {
  system: {
    dirs: {
      controllers: [packageLibDir('teams-http', 'controllers')],
    },
  },
  teams: {
    http: {
      // see docs/teams-http/README.md
      rateLimit: {
        create: { limit: 20, windowSeconds: 3600, by: 'principal' },
        invite: { limit: 20, windowSeconds: 3600, by: 'principal' },
        resend: { limit: 10, windowSeconds: 3600, by: 'principal' },
        accept: { limit: 10, windowSeconds: 600, by: 'principal' },
      },
    },
  },
};

export default teamsHttp;
