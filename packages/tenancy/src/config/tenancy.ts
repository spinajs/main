import { packageLibDirs } from '@spinajs/configuration';

// The CLI imports every file of system.dirs.cli: listing the hook's folder registers `--tenant` without an import in the app.
const tenancy = {
  system: {
    dirs: {
      cli: [...packageLibDirs('@spinajs/tenancy', 'cli')],
    },
  },
};

export default tenancy;
