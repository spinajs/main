import { packageLibDirs } from '@spinajs/util';

// The Cli imports every file of these folders: cli/commands holds one command per file, authz/cli the bridge's hook.
// Helpers stay out of both: the Cli takes the first export of each file for a command.
const tenancyOrmCli = {
  system: {
    dirs: {
      cli: [...packageLibDirs('tenancy-orm', 'cli/commands'), ...packageLibDirs('tenancy-orm', 'authz/cli')],
    },
  },
};

export default tenancyOrmCli;
