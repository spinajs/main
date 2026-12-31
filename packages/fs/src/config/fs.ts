import { packageLibDirs } from '@spinajs/util';

const fs = {
  system: {
    dirs: {
      // register fs cli commands so they are discovered by @spinajs/cli
      cli: packageLibDirs('fs', 'cli'),
    },
  },
};

export default fs;
