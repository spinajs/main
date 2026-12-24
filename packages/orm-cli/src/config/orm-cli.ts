import { packageLibDirs } from '@spinajs/util';

/**
 * Mirrors `@spinajs/cli`'s own config: `Cli` discovers commands by scanning `system.dirs.cli`,
 * so a package that ships commands has to add its own command directory to that list or the
 * classes are never handed to commander. `system.dirs.cli` is merged by concatenation, so this
 * appends to whatever `@spinajs/cli` and the application already declared.
 */
const ormCli = {
  system: {
    dirs: {
      cli: packageLibDirs('orm-cli', 'cli'),
    },
  },
};

export default ormCli;
