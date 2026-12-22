import { join, normalize, resolve } from 'path';

function dir(path: string) {
  return [
    // installed as a dependency
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'fs', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'fs', 'lib', path))),
  ];
}

// Values equal the schema defaults (src/schemas/fs.configuration.ts). fileInfo.args stays out: config files
// concatenate arrays, so a shipped ['-n'] would be prepended to the app's own list.
const fs = {
  fs: {
    middlewareTimeoutMs: 30000,
    hasher: {
      defaultAlgorithm: 'sha256',
    },
    fileInfo: {
      timeout: 30000,
    },
  },
  system: {
    dirs: {
      // register fs cli commands so they are discovered by @spinajs/cli
      cli: [...dir('cli')],
    },
  },
};

export default fs;
