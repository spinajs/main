import { packageLibDirs } from '@spinajs/util';

const authzReplayCli = {
  system: {
    dirs: {
      cli: packageLibDirs('authz-replay', 'cli/commands'),
    },
  },
};

export default authzReplayCli;
