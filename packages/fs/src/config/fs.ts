import { packageLibDirs } from '@spinajs/util';

// Values equal the schema defaults (src/schemas/fs.configuration.ts). fileInfo.args stays out: config files
// concatenate arrays, so a shipped ['-n'] would be prepended to the app's own list.
const fs = {
  fs: {
    middlewareTimeoutMs: 30000,
    hasher: {
      defaultAlgorithm: 'sha256',
    },
    fileInfo: {
      timeout: 30000,
    },
  },
  system: {
    dirs: {
      // register fs cli commands so they are discovered by @spinajs/cli
      cli: packageLibDirs('fs', 'cli'),
    },
  },
};

export default fs;
