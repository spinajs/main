import { packageLibDirs } from '@spinajs/util';

// Not cli/: the Cli imports every file it scans, and ancestors.ts there registers a model, whose table migrate-up then expects.
const authzOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('authz-orm', 'cli/commands'),
    },
  },
};

export default authzOrmCli;
