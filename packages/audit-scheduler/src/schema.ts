import { DEFAULT_TRAIL } from '@spinajs/audit';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';

const runs = {
  events: { type: 'array', items: { enum: ['started', 'retrying', 'finished', 'paused'] }, default: ['finished', 'paused'], description: "Default ['finished', 'paused']; an empty list: none." },
  schedules: { type: 'array', items: { type: 'string', minLength: 1 }, default: ['*'], description: "Schedule names or prefixes ending in '*'; default ['*']: every schedule." },
  // The audit package's own maintenance schedules: each of their runs would add an event to the trail they ship and seal.
  exclude: { type: 'array', items: { type: 'string', minLength: 1 }, default: ['audit.*'], description: "Schedule names or prefixes ending in '*' that are never recorded; default ['audit.*']." },
  statuses: { type: 'array', items: { enum: ['succeeded', 'failed', 'dead', 'aborted', 'emitted', 'skipped', 'misfired'] }, description: 'The end statuses a finished event is recorded for; unset: every status.' },
};

const properties = {
  trail: { type: 'string', minLength: 1, default: DEFAULT_TRAIL, description: "The audit trail the events are recorded in (audit.trails.<name>); default 'default'." },
  actions: { type: 'array', items: { enum: [...SCHEDULER_ACTIONS] }, default: [...SCHEDULER_ACTIONS], description: 'The operator actions that are recorded; default all of them, an empty list: none.' },
  runs: { type: 'object', propertyNames: { enum: Object.keys(runs) }, properties: runs, default: {}, description: 'Which run events are recorded.' },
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

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class AuditSchedulerConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_SCHEDULER_CONFIGURATION_SCHEMA);
  }
}
