import { packageLibDirs } from '@spinajs/util';

const auditOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('audit-orm', 'cli/commands'),
    },
  },
};

export default auditOrmCli;
