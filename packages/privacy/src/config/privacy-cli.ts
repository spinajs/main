import { packageLibDirs } from '@spinajs/util';

// Only cli/commands: the Cli takes the first export of each file there, so helpers stay in cli/.
const privacyCli = {
  system: {
    dirs: {
      cli: [...packageLibDirs('privacy', 'cli/commands')],
    },
  },
};

export default privacyCli;
