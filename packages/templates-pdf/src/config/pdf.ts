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
      options: {},
    },
  },
};

export default pdf;
