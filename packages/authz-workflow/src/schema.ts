import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-workflow.configuration.schema.json',
  $configurationModule: 'authz.workflow',
  description: 'Workflow signal authorization configuration (authz.workflow.*)',
  type: 'object',
  properties: {
    // The authz domain that decides permissioned signals.
    domain: { type: 'string', minLength: 1, default: 'root' },
    // Whether StampedSignalPrincipalFactory warns, once, that signals are authorized from the stamp alone.
    stampedPrincipalWarning: { type: 'boolean', default: true },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA);
