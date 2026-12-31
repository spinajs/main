import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const INTL_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/intl.configuration.schema.json',
  $configurationModule: 'intl',
  description: 'Internationalization configuration (intl.*)',
  type: 'object',
  properties: {
    defaultLocale: { type: 'string', minLength: 1, default: 'en' },
    locales: { type: 'array', items: { type: 'string', minLength: 1 }, default: ['en'] },
    queryParameter: { type: 'string', minLength: 1, default: 'lang' },
  },
};

registerConfigurationSchemaAtImport(INTL_CONFIGURATION_SCHEMA);
