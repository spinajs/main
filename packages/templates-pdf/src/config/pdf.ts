import { packageLibDirs } from '@spinajs/util';

const pdf = {
  system: {
    dirs: {
      cli: packageLibDirs('templates-pdf', 'cli'),
    },
  },
};

export default pdf;
