import { registerConfigurationSchemaAtImport } from '../schemas.js';

// load() sets the flags from the resolved APP_ENV before the sources merge. No config file ships them: a package
// config file merges after load() set them and would override that.
export const ENVIRONMENT_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/configuration.configuration.schema.json',
  $configurationModule: 'configuration',
  description: 'Environment flags derived from APP_ENV (configuration.*)',
  type: 'object',
  additionalProperties: true,
  properties: {
    isDevelopment: { type: 'boolean', default: false, description: 'APP_ENV resolves to the dev config suffix.' },
    isLocal: { type: 'boolean', default: false, description: 'APP_ENV resolves to the local config suffix.' },
    // No default: a reader without the flag derives it from the environment, so a missing flag never reads as "not production".
    isProduction: { type: 'boolean', description: 'APP_ENV resolves to the prod config suffix.' },
  },
};

registerConfigurationSchemaAtImport(ENVIRONMENT_CONFIGURATION_SCHEMA);
