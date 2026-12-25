import { packageLibDirs } from '@spinajs/util';

const pdf = {
  system: {
    dirs: {
      cli: packageLibDirs('templates-pdf', 'cli'),
    },
  },
  templates: {
    pdf: {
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
      options: {},
    },
  },
};

export default pdf;
