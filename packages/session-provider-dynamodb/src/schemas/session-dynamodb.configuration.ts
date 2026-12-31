import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const SESSION_DYNAMODB_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/session-provider-dynamodb.configuration.schema.json',
  $configurationModule: 'authn.session.aws',
  description: 'DynamoDbSessionProvider configuration (authn.session.aws)',
  type: 'object',
  properties: {
    table: { type: 'string', minLength: 1, description: 'Table that holds the sessions; the store refuses to start without it.' },
    config: { type: 'object', default: {}, description: 'DynamoDBClientConfig of the client: region, endpoint, credentials, ...' },
    createTable: { type: 'boolean', default: true, description: 'Create the table and turn on its TTL at the start; false when infrastructure code does it.' },
    // Without this refusal, an application upgraded from 3.x would silently lose the region and credentials of that file.
    configPath: { not: {}, description: 'Removed in 4.0: put the content of the file into config.' },
  },
};

registerConfigurationSchemaAtImport(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);
