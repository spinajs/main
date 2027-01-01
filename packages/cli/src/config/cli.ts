import { packageLibDirs } from '@spinajs/util';

const cli = {
  system: {
    dirs: {
      cli: packageLibDirs('cli', 'cli'),
    },
    cli: {
      imports: [],
    },
  },
};

export default cli;
