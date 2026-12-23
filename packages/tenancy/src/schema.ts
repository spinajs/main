import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { TENANT_STATES } from './contracts.js';
import { TENANT_ID_PATTERN } from './scope.js';
import { OVERRIDABLE_PATH_PATTERN } from './settings.js';

/** What the code uses where the configuration says nothing. */
export const TENANCY_DEFAULTS = {
  registry: 'ConfigTenantRegistry',
  access: 'PrincipalAttributeTenantAccess',
  registryCacheMs: 5000,
  config: {
    overridable: [],
  },
  http: {
    resolvers: ['domain', 'subdomain', 'path', 'header', 'principal', 'session'],
    header: 'x-tenant',
    unknownTenant: 404,
    optionalControllers: [],
    baseDomains: [],
    pathParam: 'tenant',
    principalAttribute: 'tenant',
    sessionKey: 'tenant',
  },
} as const;

const text = { type: 'string', minLength: 1 };
const texts = { type: 'array', items: text };
const CONFIG_PROPERTIES = { overridable: { type: 'array', items: { type: 'string', pattern: OVERRIDABLE_PATH_PATTERN }, default: [] } };

// Open at the root and inside `http`: tenancy.orm and later sections belong to the packages that read them.
export const TENANCY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy.configuration.schema.json',
  $configurationModule: 'tenancy',
  description: 'Tenancy configuration (tenancy.*)',
  type: 'object',
  properties: {
    registry: text,
    access: text,
    // bounds how long a process that missed a tenant change (a suspension, a deletion) keeps the old record
    registryCacheMs: { type: 'integer', minimum: 0, maximum: 60000 },
    config: {
      type: 'object',
      // A refusal, not the dropped-key warning of additionalProperties: a misspelt key would silently leave paths open or closed.
      propertyNames: { enum: Object.keys(CONFIG_PROPERTIES) },
      properties: CONFIG_PROPERTIES,
    },
    tenants: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: TENANT_ID_PATTERN },
          slug: text,
          name: text,
          state: { enum: [...TENANT_STATES] },
          domains: texts,
          placement: {
            type: 'object',
            required: ['kind', 'schema'],
            additionalProperties: false,
            properties: { kind: { const: 'schema' }, schema: text },
          },
          settings: { type: 'object' },
        },
      },
    },
    http: {
      type: 'object',
      properties: {
        resolvers: texts,
        header: text,
        unknownTenant: { enum: [404, 403] },
        optionalControllers: texts,
        baseDomains: texts,
        pathParam: text,
        principalAttribute: text,
        sessionKey: text,
      },
    },
  },
};

registerConfigurationSchemaAtImport(TENANCY_CONFIGURATION_SCHEMA);
