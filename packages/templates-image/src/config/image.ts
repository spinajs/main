import { packageLibDirs } from '@spinajs/util';

const image = {
  system: {
    dirs: {
      cli: packageLibDirs('templates-image', 'cli'),
    },
  },
};

export default image;
