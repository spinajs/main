import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// pug Options, passed to pug.compileFile() as is: keys not listed here are not checked.
export const PUG_TEMPLATES_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/templates.pug.configuration.schema.json',
  $configurationModule: 'templates.pug',
  description: 'Pug renderer options (templates.pug.*)',
  type: 'object',
  properties: {
    basedir: { type: 'string' },
    doctype: { type: 'string' },
    pretty: { type: ['boolean', 'string'] },
    filters: { type: 'object' },
    self: { type: 'boolean' },
    debug: { type: 'boolean' },
    compileDebug: { type: 'boolean' },
    globals: { type: 'array', items: { type: 'string' } },
    cache: { type: 'boolean' },
    inlineRuntimeFunctions: { type: 'boolean' },
    plugins: { type: 'array' },
  },
};

registerConfigurationSchemaAtImport(PUG_TEMPLATES_CONFIGURATION_SCHEMA);
