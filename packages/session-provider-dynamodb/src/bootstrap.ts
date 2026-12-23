import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

import { SESSION_DYNAMODB_CONFIGURATION_SCHEMA } from './schemas/session-dynamodb.configuration.js';

// At import for a module loaded after boot, and in the Bootstrapper because DI.clearCache() drops the import-time registration.
registerConfigurationSchemaAtImport(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);

/** Registers the authn.session.aws schema, so the configuration validates that subtree and fills its defaults. */
@Injectable(Bootstrapper)
export class DynamoDbSessionProviderConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);
  }
}
