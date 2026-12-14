import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

/** What the code uses where the configuration says nothing. */
export const TENANCY_ORM_DEFAULTS = { isolation: 'row', column: 'tenant_id', rls: false, maxOpenPlacements: 200, idleCloseMs: 300000, pool: { Min: 0, Max: 2, IdleTimeout: 10000 } } as const;

// No defaults here, the readers apply TENANCY_ORM_DEFAULTS. The validator coerces types: `column` lists boolean so
// that `false` is not coerced to a string, and `not` refuses `true`, which `anyOf` would coerce to the valid name "true".
export const TENANCY_ORM_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy-orm.configuration.schema.json',
  $configurationModule: 'tenancy.orm',
  description: 'Tenant isolation in the ORM (tenancy.orm.*)',
  type: 'object',
  properties: {
    isolation: { enum: ['row', 'schema'] },
    column: { type: ['string', 'boolean'], pattern: '^[A-Za-z_][A-Za-z0-9_]*$', not: { const: true } },
    rls: { type: 'boolean' },
    rlsBypassRole: { type: 'string', minLength: 1 },
    maxOpenPlacements: { type: 'integer', minimum: 1 },
    idleCloseMs: { type: 'integer', minimum: 0 },
    pool: {
      type: 'object',
      properties: {
        Min: { type: 'integer', minimum: 0 },
        Max: { type: 'integer', minimum: 1 },
        IdleTimeout: { type: 'integer', minimum: 0 },
        AcquireTimeout: { type: 'integer', minimum: 0 },
      },
    },
  },
};

registerConfigurationSchemaAtImport(TENANCY_ORM_CONFIGURATION_SCHEMA);
