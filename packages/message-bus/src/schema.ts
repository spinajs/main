import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const MESSAGE_BUS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/message-bus.configuration.schema.json',
  $configurationModule: 'messageBus',
  description: 'Message bus configuration (messageBus.*)',
  type: 'object',
  properties: {
    transport: { type: 'string', minLength: 1, description: 'Class name of the MessageTransport; unset: the only registered one that leaves the process' },
  },
};

registerConfigurationSchemaAtImport(MESSAGE_BUS_CONFIGURATION_SCHEMA);
