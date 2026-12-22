import { packageLibDirs } from '@spinajs/configuration';

// The Cli imports every file of these folders: cli/commands holds one command per file, authz/cli the bridge's hook.
// Helpers stay out of both: the Cli takes the first export of each file for a command.
const tenancyOrmCli = {
  system: {
    dirs: {
      cli: [...packageLibDirs('@spinajs/tenancy-orm', 'cli/commands'), ...packageLibDirs('@spinajs/tenancy-orm', 'authz/cli')],
    },
  },
};

export default tenancyOrmCli;
