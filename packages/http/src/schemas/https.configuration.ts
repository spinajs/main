import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// A top-level switch, not under http. The key and certificate paths are http.ssl.key and http.ssl.cert.
export const HTTPS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/https.configuration.schema.json',
  $configurationModule: 'https',
  description: 'Serve over HTTPS (https)',
  // enum, not type: coerceTypes would turn null into false and silently serve plain HTTP.
  enum: [true, false],
};

registerConfigurationSchemaAtImport(HTTPS_CONFIGURATION_SCHEMA);
