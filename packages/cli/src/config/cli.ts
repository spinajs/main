import { packageLibDirs } from '@spinajs/configuration';

const cli = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/cli', 'cli'),
    },
  },
};

export default cli;
