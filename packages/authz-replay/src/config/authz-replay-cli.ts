import { join, normalize, resolve } from 'path';

function dir(path: string) {
  return [
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'authz-replay', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'authz-replay', 'lib', path))),
  ];
}

// Only cli/commands: the Cli takes the first export of each file there, so helpers and barrels must stay out.
const authzReplayCli = {
  system: {
    dirs: {
      cli: [...dir('cli/commands')],
    },
  },
};

export default authzReplayCli;
