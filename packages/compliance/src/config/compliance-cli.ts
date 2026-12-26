import { packageLibDirs } from '@spinajs/util';

const complianceCli = {
  system: {
    dirs: {
      cli: packageLibDirs('compliance', 'cli/commands'),
    },
  },
};

export default complianceCli;
