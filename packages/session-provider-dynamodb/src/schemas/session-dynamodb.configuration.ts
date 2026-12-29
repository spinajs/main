import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const SESSION_DYNAMODB_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/session-provider-dynamodb.configuration.schema.json',
  $configurationModule: 'authn.session.aws',
  description: 'DynamoDbSessionProvider configuration (authn.session.aws)',
  type: 'object',
  properties: {
    table: { type: 'string', minLength: 1, description: 'Table that holds the sessions; the store refuses to start without it.' },
    config: { type: 'object', description: 'DynamoDBClientConfig of the client: region, endpoint, credentials, ...' },
    configPath: { type: 'string', minLength: 1, description: 'JSON file merged over config; its top-level accessKeyId and secretAccessKey become credentials.' },
    readCapacityUnits: { type: 'integer', minimum: 1, default: 10, description: 'Provisioned read capacity of a table the store creates.' },
    writeCapacityUnits: { type: 'integer', minimum: 1, default: 10, description: 'Provisioned write capacity of a table the store creates.' },
  },
};

registerConfigurationSchemaAtImport(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);
