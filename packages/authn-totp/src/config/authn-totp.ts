import { packageLibDir } from '@spinajs/util';

const authnTotp = {
  system: {
    dirs: {
      cli: [packageLibDir('authn-totp', 'cli')],
    },
  },
};

export default authnTotp;
