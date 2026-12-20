import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const MSGRAPH_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/msgraph.configuration.schema.json',
  $configurationModule: 'msgraph',
  description: 'Microsoft Graph client configuration (msgraph.*)',
  type: 'object',
  properties: {
    provider: { type: ['string', 'null'], pattern: '^[a-z0-9_-]{1,59}$', description: 'The authn.oidc provider whose stored tokens call Graph.' },
    baseUrl: { type: 'string', pattern: '^https://' },
    retry: {
      type: 'object',
      properties: {
        maxAttempts: { type: 'integer', minimum: 1, maximum: 5 },
        maxWaitMs: { type: 'integer', minimum: 0, maximum: 300000 },
      },
    },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000 },
    files: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, maximum: 1073741824, description: 'The largest body held in memory, in either direction; a larger one answers 413.' },
      },
    },
  },
};

registerConfigurationSchemaAtImport(MSGRAPH_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class MsGraphConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(MSGRAPH_CONFIGURATION_SCHEMA);
  }
}
