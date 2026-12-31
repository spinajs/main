import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// Ajv's option types: a boolean, or one of its named modes.
const ajvOption = (defaultValue: boolean, ...modes: string[]) => ({ anyOf: [{ type: 'boolean' }, { enum: modes }], default: defaultValue });

const CONFIGURATION_SCHEMA = {
  $id: 'spinajs/validation.configuration.schema.json',
  $configurationModule: 'validation',
  description: 'Validation module configuration schema',
  type: 'object',
  properties: {
    allErrors: { type: 'boolean', default: true },
    removeAdditional: ajvOption(false, 'all', 'failing'),
    useDefaults: ajvOption(true, 'empty'),
    coerceTypes: ajvOption(true, 'array'),
    messages: { type: 'boolean', default: false },
    strict: {
      anyOf: [
        {
          type: 'object',
          required: ['idPrefixes'],
          properties: {
            idPrefixes: { type: 'array', items: { type: 'string', minLength: 1 } },
            ajvStrict: { anyOf: [{ type: 'boolean' }, { enum: ['log'] }] },
          },
        },
        { enum: ['log'] },
        { type: 'boolean' },
      ],
      default: { idPrefixes: ['authn.', 'authz.'] },
      description: "An object: schemas whose $id starts with one of idPrefixes are validated with coerceTypes off. A boolean or 'log': Ajv's own strict mode.",
    },
  },
};

registerConfigurationSchemaAtImport(CONFIGURATION_SCHEMA);

export default CONFIGURATION_SCHEMA;
