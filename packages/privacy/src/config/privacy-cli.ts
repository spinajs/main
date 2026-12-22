import { join, normalize, resolve } from 'path';

function dir(path: string) {
  return [
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'privacy', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'privacy', 'lib', path))),
  ];
}

// Only cli/commands: the Cli takes the first export of each file there, so helpers stay in cli/.
const privacyCli = {
  system: {
    dirs: {
      cli: [...dir('cli/commands')],
    },
  },
  privacy: {
    audit: { keep: [] as string[], reads: false },
    retention: { batch: 500 },
    erase: { chunk: 500 },
  },
};

export default privacyCli;
