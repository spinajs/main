import { packageLibDirs } from '@spinajs/util';

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const complianceCli = {
  system: {
    dirs: {
      cli: packageLibDirs('compliance', 'cli/commands'),
    },
  },
};

export default complianceCli;
