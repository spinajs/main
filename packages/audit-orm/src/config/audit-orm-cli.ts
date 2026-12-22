import { packageLibDirs } from '@spinajs/util';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const auditOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('audit-orm', 'cli/commands'),
    },
  },
};

export default auditOrmCli;
