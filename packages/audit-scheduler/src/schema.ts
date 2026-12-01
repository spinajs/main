import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';

const properties = {
  trail: { type: 'string', minLength: 1, description: "The audit trail the events are recorded in (audit.trails.<name>); unset: 'default'." },
  actions: { type: 'array', items: { enum: [...SCHEDULER_ACTIONS] }, description: 'The operator actions that are recorded; unset: all of them, an empty list: none.' },
};

// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key with a warning
// and record into the wrong trail.
export const AUDIT_SCHEDULER_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.scheduler.configuration.schema.json',
  $configurationModule: 'audit.scheduler',
  description: 'Recording of scheduler operator actions and run outcomes by @spinajs/audit-scheduler (audit.scheduler.*).',
  type: 'object',
  propertyNames: { enum: Object.keys(properties) },
  properties,
};

registerConfigurationSchemaAtImport(AUDIT_SCHEDULER_CONFIGURATION_SCHEMA);
