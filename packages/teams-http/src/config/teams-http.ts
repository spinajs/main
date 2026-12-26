import { packageLibDir } from '@spinajs/util';

const teamsHttp = {
  system: {
    dirs: {
      controllers: [packageLibDir('teams-http', 'controllers')],
    },
  },
};

export default teamsHttp;
