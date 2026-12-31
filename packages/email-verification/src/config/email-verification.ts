import { packageLibDirs } from '@spinajs/util';

const emailVerification = {
  system: {
    dirs: {
      cli: packageLibDirs('email-verification', 'cli'),
    },
  },
};

export default emailVerification;
