import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const count = (description: string) => ({ type: 'integer', minimum: 1, default: 500, description });
const section = (properties: Record<string, object>, description: string) => ({ type: 'object', default: {}, propertyNames: { enum: Object.keys(properties) }, properties, description });

const properties = {
  audit: section(
    {
      keep: { type: 'array', items: { type: 'string', minLength: 1 }, default: [], description: 'Audit trails an erasure leaves untouched (kept under a legal obligation).' },
      reads: { type: 'boolean', default: false, description: 'Record reads of personal columns as audit read events through @spinajs/privacy/audit-orm.' },
    },
    'How erasure and reads of personal data meet the audit trail.',
  ),
  retention: section({ batch: count('Rows blanked or deleted per statement of a retention run.') }, 'Retention of personal data.'),
  erase: section({ chunk: count('Keys per statement when an export or an erasure walks the cascade plan.') }, 'Subject export and erasure.'),
};

// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key with a
// warning, and an erasure would then blank a trail the app meant to keep.
export const PRIVACY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/privacy.configuration.schema.json',
  $configurationModule: 'privacy',
  description: 'Personal data handling by @spinajs/privacy (privacy.*).',
  type: 'object',
  propertyNames: { enum: Object.keys(properties) },
  properties,
};

registerConfigurationSchemaAtImport(PRIVACY_CONFIGURATION_SCHEMA);
