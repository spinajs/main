import { packageLibDirs } from '@spinajs/util';

const authnTotp = {
  system: {
    dirs: {
      cli: packageLibDirs('authn-totp', 'cli'),
    },
  },
};

export default authnTotp;
