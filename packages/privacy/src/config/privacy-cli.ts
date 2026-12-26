import { packageLibDirs } from '@spinajs/util';

// Not cli/: the Cli would warn on every run about the base class there, which has no @Command.
const privacyCli = {
  system: {
    dirs: {
      cli: [...packageLibDirs('privacy', 'cli/commands')],
    },
  },
  privacy: {
    audit: { keep: [] as string[], reads: false },
    retention: { batch: 500 },
    erase: { chunk: 500 },
  },
};

export default privacyCli;
