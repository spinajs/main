import { packageLibDirs } from '@spinajs/util';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const authzReplayCli = {
  system: {
    dirs: {
      cli: packageLibDirs('authz-replay', 'cli/commands'),
    },
  },
};

export default authzReplayCli;
