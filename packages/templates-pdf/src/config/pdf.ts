import { join, normalize, resolve } from 'path';

function dir(path: string) {
  return [
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'templates-pdf', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'templates-pdf', 'lib', path))),
  ];
}

const pdf = {
  system: {
    dirs: {
      cli: [...dir('cli')],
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
      debug: {
        close: true,
      },
      options: {},
    },
  },
};

export default pdf;
