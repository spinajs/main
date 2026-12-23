import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

export const WORKFLOW_AUDIT_EVENTS = ['instance.started', 'instance.signalled', 'instance.cancel-requested', 'instance.retry-requested', 'step.finished', 'step.compensated', 'instance.finished'] as const;

export const WORKFLOW_AUDIT_STEP_KINDS = ['step', 'emit', 'sleep', 'wait', 'marker'] as const;

const properties = {
  trail: { type: 'string', minLength: 1, description: 'The audit trail the events are recorded in (audit.trails.<name>). Required: naming it is what turns recording on.' },
  events: { type: 'array', items: { enum: [...WORKFLOW_AUDIT_EVENTS] }, default: [...WORKFLOW_AUDIT_EVENTS], description: 'The workflow lifecycle events that are recorded; default all of them, an empty list: none.' },
  // ctx.now(), uuid() and random() are journaled as markers: one trail row per call unless asked for (GV-Q7 A).
  kinds: { type: 'array', items: { enum: [...WORKFLOW_AUDIT_STEP_KINDS] }, default: ['step', 'emit'], description: "The step kinds whose step.finished events are recorded; default ['step', 'emit']." },
  workflows: { type: 'array', items: { type: 'string', minLength: 1 }, default: ['*'], description: "Workflow names or prefixes ending in '*'; default ['*']: every workflow." },
  exclude: { type: 'array', items: { type: 'string', minLength: 1 }, default: [], description: "Workflow names or prefixes ending in '*' that are never recorded; default none." },
};

// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key with a
// warning and record into the wrong trail or the wrong workflows. `trail` is required because the configuration gives
// an unset module an empty object whenever the schema accepts one, which would turn recording on in every app (D13).
// For the same reason the package ships no config file: a shipped section without a trail would fail every boot.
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

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class AuditWorkflowConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_WORKFLOW_CONFIGURATION_SCHEMA);
  }
}
