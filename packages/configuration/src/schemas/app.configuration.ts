import { registerConfigurationSchemaAtImport } from '../schemas.js';

export const APP_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/app.configuration.schema.json',
  $configurationModule: 'app',
  description: 'Application identity (app.*)',
  type: 'object',
  // Applications keep settings of their own under `app`.
  additionalProperties: true,
  properties: {
    name: { type: 'string', default: 'spinajs', description: 'Application name.' },
    version: { type: 'string', default: '1.0.0', description: 'Application version.' },
  },
};

registerConfigurationSchemaAtImport(APP_CONFIGURATION_SCHEMA);
