import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { UNSAFE_KEYS } from '@spinajs/util';
import { TENANT_STATES } from './contracts.js';
import { TENANT_ID_PATTERN } from './scope.js';
import { CLOSED_CONFIGURATION_ROOTS, OVERRIDABLE_PATH_PATTERN } from './settings.js';

/** What tenancy-http uses where the configuration says nothing; the same values as the schema defaults. */
export const TENANCY_DEFAULTS = {
  http: {
    resolvers: ['domain', 'subdomain', 'path', 'header', 'principal', 'session'],
    header: 'x-tenant',
    unknownTenant: 404,
    baseDomains: [],
    pathParam: 'tenant',
    principalAttribute: 'tenant',
    sessionKey: 'tenant',
  },
} as const;

const text = { type: 'string', minLength: 1 };
const texts = { type: 'array', items: text };
const either = (names: Iterable<string>): string => [...names].join('|');
const CLOSED_PATH_PATTERN = `^(?:${either(CLOSED_CONFIGURATION_ROOTS)})(?:\\.|$)|(?:^|\\.)(?:${either(UNSAFE_KEYS)})(?:\\.|$)`;
const CONFIG_PROPERTIES = {
  overridable: {
    type: 'array',
    items: {
      type: 'string',
      pattern: OVERRIDABLE_PATH_PATTERN,
      description: `A dotted configuration path outside ${CLOSED_CONFIGURATION_ROOTS.join(', ')}, with no ${[...UNSAFE_KEYS].join(', ')} segment`,
      not: { pattern: CLOSED_PATH_PATTERN },
    },
    default: [],
  },
};

// Open at the root and inside `http`: tenancy.orm and later sections belong to the packages that read them.
export const TENANCY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy.configuration.schema.json',
  $configurationModule: 'tenancy',
  description: 'Tenancy configuration (tenancy.*)',
  type: 'object',
  properties: {
    registry: { ...text, default: 'ConfigTenantRegistry' },
    // No default: unset picks AuthzTenantAccess when it is registered, else PrincipalAttributeTenantAccess.
    access: text,
    // bounds how long a process that missed a tenant change (a suspension, a deletion) keeps the old record
    registryCacheMs: { type: 'integer', minimum: 0, maximum: 60000, default: 5000 },
    config: {
      type: 'object',
      default: {},
      // A refusal, not the dropped-key warning of additionalProperties: a misspelt key would silently leave paths open or closed.
      propertyNames: { enum: Object.keys(CONFIG_PROPERTIES) },
      properties: CONFIG_PROPERTIES,
    },
    tenants: {
      type: 'array',
      default: [],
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
      default: {},
      properties: {
        resolvers: { ...texts, default: ['domain', 'subdomain', 'path', 'header', 'principal', 'session'] },
        header: { ...text, default: 'x-tenant' },
        unknownTenant: { enum: [404, 403], default: 404 },
        baseDomains: { ...texts, default: [] },
        pathParam: { ...text, default: 'tenant' },
        principalAttribute: { ...text, default: 'tenant' },
        sessionKey: { ...text, default: 'tenant' },
      },
    },
  },
};

registerConfigurationSchemaAtImport(TENANCY_CONFIGURATION_SCHEMA);

/** Registers the tenancy.* schema again at boot: DI.clearCache() drops the registration made at import. */
@Injectable(Bootstrapper)
export class TenancyConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(TENANCY_CONFIGURATION_SCHEMA);
  }
}
