import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const WORKFLOW_AUDIT_EVENTS = ['instance.started', 'instance.signalled', 'instance.cancel-requested', 'instance.retry-requested', 'step.finished', 'step.compensated', 'instance.finished'] as const;

export const WORKFLOW_AUDIT_STEP_KINDS = ['step', 'emit', 'sleep', 'wait', 'marker'] as const;

const properties = {
  trail: { type: 'string', minLength: 1, description: 'The audit trail the events are recorded in (audit.trails.<name>). Required: naming it is what turns recording on.' },
  events: { type: 'array', items: { enum: [...WORKFLOW_AUDIT_EVENTS] }, description: 'The workflow lifecycle events that are recorded; unset: all of them, an empty list: none.' },
  kinds: { type: 'array', items: { enum: [...WORKFLOW_AUDIT_STEP_KINDS] }, description: "The step kinds whose step.finished events are recorded; unset: ['step', 'emit']." },
  workflows: { type: 'array', items: { type: 'string', minLength: 1 }, description: "Workflow names or prefixes ending in '*'; unset: every workflow." },
  exclude: { type: 'array', items: { type: 'string', minLength: 1 }, description: "Workflow names or prefixes ending in '*' that are never recorded; unset: none." },
};

// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key with a
// warning and record into the wrong trail or the wrong workflows. `trail` is required because the configuration gives
// an unset module an empty object whenever the schema accepts one, which would turn recording on in every app (D13).
export const AUDIT_WORKFLOW_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.workflow.configuration.schema.json',
  $configurationModule: 'audit.workflow',
  description: 'Recording of workflow instances and steps by @spinajs/audit-workflow (audit.workflow.*). Without this section nothing is recorded.',
  type: 'object',
  propertyNames: { enum: Object.keys(properties) },
  required: ['trail'],
  properties,
};

registerConfigurationSchemaAtImport(AUDIT_WORKFLOW_CONFIGURATION_SCHEMA);
