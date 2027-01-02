import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

/** The tuple stores `authz.<model>.store` may name. */
export const REBAC_STORE_NAMES = Object.freeze(['DbTupleStore', 'MemoryTupleStore'] as const);
export const REBAC_DEFAULT_STORE = 'DbTupleStore';
export const REBAC_DEFAULT_LIMITS = Object.freeze({ maxDepth: 8, maxCalls: 10_000 });

const name = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.-]*$' };

// propertyNames closes each form: with additionalProperties: false the configuration's removeAdditional deletes the key of every other form.
const rewrite = {
  description: "A rewrite: 'relation', 'tupleset->relation', or { computed } | { tupleToUserset } | { union } | { intersection } | { exclusion }",
  oneOf: [
    { type: 'string', minLength: 1 },
    { type: 'object', required: ['computed'], propertyNames: { enum: ['computed'] }, properties: { computed: name } },
    { type: 'object', required: ['tupleToUserset'], propertyNames: { enum: ['tupleToUserset'] }, properties: { tupleToUserset: { type: 'object', required: ['tupleset', 'computed'], additionalProperties: false, properties: { tupleset: name, computed: name } } } },
    { type: 'object', required: ['union'], propertyNames: { enum: ['union'] }, properties: { union: { type: 'array', minItems: 1 } } },
    { type: 'object', required: ['intersection'], propertyNames: { enum: ['intersection'] }, properties: { intersection: { type: 'array', minItems: 1 } } },
    { type: 'object', required: ['exclusion'], propertyNames: { enum: ['exclusion'] }, properties: { exclusion: { type: 'object', required: ['base', 'subtract'], additionalProperties: false, properties: { base: {}, subtract: {} } } } },
  ],
};

// A literal, so the compiler can read it. The model checks the namespaces again when it compiles them.
export const AUTHZ_REBAC_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-rebac.configuration.schema.json',
  $configurationModule: 'authz.rebac',
  description: 'ReBAC configuration (authz.rebac.*)',
  type: 'object',
  properties: {
    store: { type: 'string', enum: [...REBAC_STORE_NAMES], default: REBAC_DEFAULT_STORE },
    limit: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        maxDepth: { type: 'integer', minimum: 1, default: REBAC_DEFAULT_LIMITS.maxDepth },
        maxCalls: { type: 'integer', minimum: 1, default: REBAC_DEFAULT_LIMITS.maxCalls },
      },
    },
    namespaces: {
      type: 'object',
      default: {},
      propertyNames: name,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        properties: {
          relations: { type: 'object', propertyNames: name, additionalProperties: { type: 'array', items: { type: 'string', minLength: 1 } } },
          permissions: { type: 'object', propertyNames: name, additionalProperties: rewrite },
        },
      },
    },
    permissions: { type: 'object', default: {}, additionalProperties: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.-]*#[A-Za-z_][A-Za-z0-9_.-]*$' } },
    caveats: {
      type: 'object',
      default: {},
      propertyNames: name,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['params', 'expr'],
        properties: {
          params: { type: 'object', additionalProperties: { enum: ['string', 'int', 'double', 'bool', 'timestamp', 'ipaddress', 'list<string>'] } },
          expr: { type: 'object' },
        },
      },
    },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_REBAC_CONFIGURATION_SCHEMA);
