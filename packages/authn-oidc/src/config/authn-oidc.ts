import { packageLibDir } from '@spinajs/util';

const authnOidc = {
  system: {
    dirs: {
      // Controllers are found by a filesystem scan, not by import.
      controllers: [packageLibDir('authn-oidc', 'controllers')],
    },
  },
};

export default authnOidc;
