import { packageLibDirs } from '@spinajs/util';

// Not cli/: the Cli would warn on every run about the base class there, which has no @Command.
const replayOrmCli = {
  system: {
    dirs: {
      cli: packageLibDirs('replay-orm', 'cli/commands'),
    },
  },
};

export default replayOrmCli;
