import { packageLibDirs } from '@spinajs/configuration';

// Only the CLI scan dir: the emailVerification defaults live in the schema.
const emailVerification = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/email-verification', 'cli'),
    },
  },
};

export default emailVerification;
