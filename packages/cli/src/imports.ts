import { resolve } from 'node:path';
import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Configuration } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';

export const CLI_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/cli.configuration.schema.json',
  $configurationModule: 'system.cli',
  description: 'Settings of the spinajs bin (system.cli.*)',
  type: 'object',
  additionalProperties: false,
  properties: {
    imports: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      default: [],
      description: 'Modules the spinajs bin imports after the configuration loads, in order: file paths, relative ones resolved against the working directory, or file: URLs.',
    },
  },
};

// Only the bin imports this module: apps that import @spinajs/cli do not get the system.cli schema.
registerConfigurationSchemaAtImport(CLI_CONFIGURATION_SCHEMA);

/**
 * Imports the modules `system.cli.imports` lists, one after another, so a command sees what the application registers
 * at import (ORM drivers, models, migrations).
 */
export async function importCliModules(configuration: Configuration): Promise<void> {
  for (const entry of configuration.get<string[]>('system.cli.imports', [])) {
    try {
      await DI.__spinajs_require__(entry.startsWith('file:') ? entry : resolve(entry));
    } catch (err) {
      throw new Error(`Cannot import ${entry} ( system.cli.imports ): ${errorMessage(err)}`, { cause: err });
    }
  }
}
