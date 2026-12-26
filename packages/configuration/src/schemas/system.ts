import { registerConfigurationSchemaAtImport } from '../schemas.js';

// An empty entry would make a scan start at the root of the disk.
const DIR_LIST = { type: 'array', items: { type: 'string', minLength: 1 } };

export const SYSTEM_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/system.configuration.schema.json',
  $configurationModule: 'system',
  description: 'Framework-level settings (system.*)',
  type: 'object',
  additionalProperties: true,
  properties: {
    dirs: {
      type: 'object',
      default: {},
      properties: {
        locales: { ...DIR_LIST, default: [], description: 'Directories of the translation files.' },
        migrations: { ...DIR_LIST, default: [], description: 'Directories of the migration files; an empty list scans the default ones.' },
        schemas: { ...DIR_LIST, description: 'Directories of the JSON schema files that @spinajs/validation loads.' },
      },
      additionalProperties: { oneOf: [{ type: 'string' }, DIR_LIST] },
    },
    manifest: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        path: { type: 'string', minLength: 1, default: 'app.manifest.json', description: 'app.manifest.json written by `spinajs build`; relative to the working directory.' },
        mode: {
          type: 'string',
          enum: ['off', 'prefer', 'require'],
          default: 'off',
          description: 'off: directory scans only. prefer: the manifest when the file exists and its hash matches, else directory scans. require: manifest only; a missing manifest or section fails the boot.',
        },
      },
    },
    usage: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean', default: true, description: 'Anonymous usage ping (hashed project id, @spinajs package versions, Node version). See docs/usage.' },
      },
    },
  },
};

// Registered at import: `system.*` is read by every package before any Bootstrapper runs.
registerConfigurationSchemaAtImport(SYSTEM_CONFIGURATION_SCHEMA);
