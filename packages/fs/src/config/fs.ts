import { packageLibDirs } from '@spinajs/configuration';

const fs = {
  system: {
    dirs: {
      // register fs cli commands so they are discovered by @spinajs/cli
      cli: packageLibDirs('@spinajs/fs', 'cli'),
    },
  },
};

export default fs;
