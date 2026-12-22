import { packageLibDirs } from '@spinajs/configuration';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const authzOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/authz-orm', 'cli/commands'),
    },
  },
};

export default authzOrmCli;
