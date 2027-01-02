import { packageLibDirs } from '@spinajs/util';

// Only the CLI scan dir. A non-empty system.dirs.migrations would replace the orm's defaults in every app (see
// authn-token's config); the migration and the models register through their decorators.
const authnKeys = {
  system: {
    dirs: {
      cli: packageLibDirs('authn-keys', 'cli'),
    },
  },
  cache: {
    caches: { 'authn-keys': { maxEntries: 10_000 } },
  },
};

export default authnKeys;
