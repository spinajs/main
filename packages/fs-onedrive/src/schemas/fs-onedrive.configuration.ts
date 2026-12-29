import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const FS_ONEDRIVE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/fs-onedrive.configuration.schema.json',
  $configurationModule: 'fs.onedrive',
  description: 'OneDrive endpoints (fs.onedrive.*)',
  type: 'object',
  properties: {
    aad_endpoint: { type: 'string', format: 'uri', default: 'https://login.microsoftonline.com/', description: 'Authority host of the client secret credential.' },
    graph_endpoint: { type: 'string', format: 'uri', default: 'https://graph.microsoft.com/', description: 'Graph base URL; the client appends the API version.' },
  },
};

registerConfigurationSchemaAtImport(FS_ONEDRIVE_CONFIGURATION_SCHEMA);
