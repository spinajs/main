import { packageLibDirs } from '@spinajs/util';

// Only the CLI scan dir: the emailVerification defaults live in the schema.
const emailVerification = {
  system: {
    dirs: {
      cli: packageLibDirs('email-verification', 'cli'),
    },
  },
};

export default emailVerification;
