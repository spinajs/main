import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

import { HOOKS_CONFIGURATION_SCHEMA } from './schema.js';

registerConfigurationSchemaAtImport(HOOKS_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class HooksConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(HOOKS_CONFIGURATION_SCHEMA);
  }
}
