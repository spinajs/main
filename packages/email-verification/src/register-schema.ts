import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

import { EMAIL_VERIFICATION_CONFIGURATION_SCHEMA } from './schema.js';

registerConfigurationSchemaAtImport(EMAIL_VERIFICATION_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the import-time registration and the module top level runs once per process.
@Injectable(Bootstrapper)
export class EmailVerificationConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(EMAIL_VERIFICATION_CONFIGURATION_SCHEMA);
  }
}
