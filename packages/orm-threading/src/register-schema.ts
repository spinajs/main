import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

import { THREADING_MUTEX_CONFIGURATION_SCHEMA } from './schemas/threading.configuration.js';

registerConfigurationSchemaAtImport(THREADING_MUTEX_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the import-time registration, and a module's top level runs once per process.
@Injectable(Bootstrapper)
export class OrmThreadingConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(THREADING_MUTEX_CONFIGURATION_SCHEMA);
  }
}
