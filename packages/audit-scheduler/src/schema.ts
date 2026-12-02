import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';

const runs = {
  events: { type: 'array', items: { enum: ['started', 'retrying', 'finished', 'paused'] }, description: "Unset: ['finished', 'paused']; an empty list: none." },
  schedules: { type: 'array', items: { type: 'string', minLength: 1 }, description: "Schedule names or prefixes ending in '*'; unset: every schedule." },
  exclude: { type: 'array', items: { type: 'string', minLength: 1 }, description: "Schedule names or prefixes ending in '*' that are never recorded; unset: ['audit.*']." },
  statuses: { type: 'array', items: { enum: ['succeeded', 'failed', 'dead', 'aborted', 'emitted', 'skipped', 'misfired'] }, description: 'The end statuses a finished event is recorded for; unset: every status.' },
};

const properties = {
  trail: { type: 'string', minLength: 1, description: "The audit trail the events are recorded in (audit.trails.<name>); unset: 'default'." },
  actions: { type: 'array', items: { enum: [...SCHEDULER_ACTIONS] }, description: 'The operator actions that are recorded; unset: all of them, an empty list: none.' },
  runs: { type: 'object', propertyNames: { enum: Object.keys(runs) }, properties: runs, description: 'Which run events are recorded.' },
};

// propertyNames, not additionalProperties (here and in runs): the configuration's removeAdditional would drop a misspelt
// key with a warning and record into the wrong trail or the wrong runs.
export const AUDIT_SCHEDULER_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.scheduler.configuration.schema.json',
  $configurationModule: 'audit.scheduler',
  description: 'Recording of scheduler operator actions and run outcomes by @spinajs/audit-scheduler (audit.scheduler.*).',
  type: 'object',
  propertyNames: { enum: Object.keys(properties) },
  properties,
};

registerConfigurationSchemaAtImport(AUDIT_SCHEDULER_CONFIGURATION_SCHEMA);
