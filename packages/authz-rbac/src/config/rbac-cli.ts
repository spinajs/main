import { packageLibDirs } from '@spinajs/util';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const rbacCli = {
  system: {
    dirs: {
      cli: packageLibDirs('authz-rbac', 'cli/commands'),
    },
  },
};

export default rbacCli;
