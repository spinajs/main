import { packageLibDirs } from '@spinajs/configuration';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const auditOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/audit-orm', 'cli/commands'),
    },
  },
};

export default auditOrmCli;
