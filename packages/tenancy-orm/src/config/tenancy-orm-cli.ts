import { join, normalize, resolve } from 'path';

function dir(path: string): string[] {
  return [
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'tenancy-orm', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'tenancy-orm', 'lib', path))),
  ];
}

// The Cli imports every file of these folders: cli/commands holds one command per file, authz/cli the bridge's hook.
// Helpers stay out of both: the Cli takes the first export of each file for a command.
const tenancyOrmCli = {
  system: {
    dirs: {
      cli: [...dir('cli/commands'), ...dir('authz/cli')],
    },
  },
};

export default tenancyOrmCli;
