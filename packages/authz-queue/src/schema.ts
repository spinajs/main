import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const name = { type: 'string', minLength: 1 };

export const AUTHZ_QUEUE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-queue.configuration.schema.json',
  $configurationModule: 'authz.queue',
  description: 'Queue authorization configuration (authz.queue.*)',
  type: 'object',
  properties: {
    // The authz domain whose principal a message carries and whose runAs its handler uses.
    domain: { ...name, default: 'root' },
    // Whether StampedInitiatorPrincipalFactory warns, once, that jobs run from the stamp alone; false for an app that accepts that.
    stampedInitiatorWarning: { type: 'boolean', default: true },
    // 'deny' refuses a runAs: 'system' job with no access and no @SystemTask(reason) before it runs; 'warn' lets it run and logs once per job class.
    systemTask: { type: 'string', enum: ['warn', 'deny'], default: 'deny' },
  },
};

// A left-over route means several processes, which would no longer hear each other: refused, not ignored.
export const AUTHZ_CHANGE_ROUTE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-queue-change-route.configuration.schema.json',
  $configurationModule: 'queue.routing',
  description: 'The removed route of the authorization changes (queue.routing.AuthzChangeEvent)',
  type: 'object',
  properties: { AuthzChangeEvent: { not: {}, description: 'Removed in 4.0: import @spinajs/authz-cache with a transport and set authz.bus.service' } },
};

registerConfigurationSchemaAtImport(AUTHZ_QUEUE_CONFIGURATION_SCHEMA);
registerConfigurationSchemaAtImport(AUTHZ_CHANGE_ROUTE_CONFIGURATION_SCHEMA);
