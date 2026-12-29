import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const INTL_HTTP_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/intl-http.configuration.schema.json',
  $configurationModule: 'intl.http',
  description: 'Request language over HTTP (intl.http.*)',
  type: 'object',
  properties: {
    vary: { type: 'boolean', default: true },
  },
};

registerConfigurationSchemaAtImport(INTL_HTTP_CONFIGURATION_SCHEMA);
