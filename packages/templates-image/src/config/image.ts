import { packageLibDirs } from '@spinajs/util';

const image = {
  system: {
    dirs: {
      cli: packageLibDirs('templates-image', 'cli'),
    },
  },
  templates: {
    image: {
      static: {
        portRange: [3000, 4000],
      },
      args: {
        headless: true,
      },
      renderDurationWarning: 5000,
      navigationTimeout: 30000,
      renderTimeout: 30000,
      blockedAddresses: [],
      debug: {
        close: true,
      },
    },
  },
};

export default image;
