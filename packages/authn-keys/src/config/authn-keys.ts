import { packageLibDirs } from '@spinajs/configuration';

// Only the CLI scan dir. A non-empty system.dirs.migrations would replace the orm's defaults in every app (see
// authn-token's config); the migration and the models register through their decorators. The authn.keys defaults
// live in the authn schema.
const authnKeys = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/authn-keys', 'cli'),
    },
  },
};

export default authnKeys;
