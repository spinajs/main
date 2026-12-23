import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { WORKFLOW_CONFIGURATION_SCHEMA } from './schemas/workflow.configuration.js';

// The engine reads the section as the schema defaults it; DI.clearCache() drops this registration, the Bootstrapper restores it.
registerConfigurationSchemaAtImport(WORKFLOW_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class WorkflowBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(WORKFLOW_CONFIGURATION_SCHEMA);
  }
}
