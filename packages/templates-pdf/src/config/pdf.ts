import { packageLibDirs } from '@spinajs/configuration';

const pdf = {
  system: {
    dirs: {
      cli: [...packageLibDirs('@spinajs/templates-pdf', 'cli')],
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
