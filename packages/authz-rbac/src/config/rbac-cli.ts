import { packageLibDirs } from '@spinajs/util';

// Not cli/: the Cli would warn on every run about the base classes there, which have no @Command.
const rbacCli = {
  system: {
    dirs: {
      cli: packageLibDirs('authz-rbac', 'cli/commands'),
    },
  },
};

export default rbacCli;
