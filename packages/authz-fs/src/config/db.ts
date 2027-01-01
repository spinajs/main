import { ConfigVar, Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

// Package config merges before the app's, so an app's db.Aliases['authz-fs-acl'] wins. The alias follows the key the
// migrations read. A ConfigVar keeps its first truthy value: before the Configuration is cached it answers nothing.
const authzFsConfig = {
  db: {
    Aliases: {
      'authz-fs-acl': new ConfigVar(() => {
        const configuration = DI.get<Configuration>(Configuration);
        return configuration?.get<string>('authz.fsAcl.connection');
      }),
    },
  },
  authz: {
    fsAcl: {
      // Not left to the schema: the alias above reads it in an app that has the package installed and not imported.
      connection: 'default',
    },
  },
};

export default authzFsConfig;
