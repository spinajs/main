import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { CONFIGURATION_SCHEMA, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { SCHEDULER_CONFIGURATION_SCHEMA } from './schemas/scheduler.configuration.js';

// Also at import: DI.clearCache() drops the Bootstrapper's registration, and the schema holds the scheduler defaults.
registerConfigurationSchemaAtImport(SCHEDULER_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class SchedulerBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    DI.register(SCHEDULER_CONFIGURATION_SCHEMA).asValue(CONFIGURATION_SCHEMA.key);
  }
}
