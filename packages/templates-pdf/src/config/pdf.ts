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
        portRange: [],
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
