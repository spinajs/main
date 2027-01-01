import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const SESSION_DB_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/session-provider-db.configuration.schema.json',
  $configurationModule: 'authn.session.db',
  description: 'DbSessionStore configuration (authn.session.db)',
  type: 'object',
  properties: {
    // setInterval runs a delay above 2^31-1 every millisecond.
    cleanupInterval: { type: 'integer', minimum: 0, maximum: 2147483647, default: 600000, description: 'Milliseconds between two sweeps of expired sessions in each instance; 0 starts no timer.' },
    cleanupBatch: { type: 'integer', minimum: 1, default: 500, description: 'Rows a sweep selects and deletes per statement.' },
  },
};

registerConfigurationSchemaAtImport(SESSION_DB_CONFIGURATION_SCHEMA);
