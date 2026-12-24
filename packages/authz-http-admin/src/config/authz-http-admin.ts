import { packageLibDir } from '@spinajs/util';

const authzHttpAdmin = {
  system: {
    dirs: {
      controllers: [packageLibDir('authz-http-admin', 'controllers')],
    },
  },
};

export default authzHttpAdmin;
