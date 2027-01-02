import { packageLibDirs } from '@spinajs/util';

const authnToken = {
  system: {
    dirs: {
      // CLI commands are found by a filesystem scan ( `@ListFromFiles` ), so
      // without this entry the shipped commands are unreachable in a consuming app.
      cli: packageLibDirs('authn-token', 'cli'),

      // No `migrations` entry: a non-empty `system.dirs.migrations` replaces the app's default scan set. The
      // migrations carry `@Migration` and are found in the DI registry instead.
    },
  },
  cache: {
    caches: { 'authn-token': { maxEntries: 10_000 } },
  },
  authn: {
    token: {
      // Repeats the schema default: read in an app that has this package installed and does not import it.
      generation: { service: 'SecureRandomTokenProvider' },
    },
  },
};

export default authnToken;
