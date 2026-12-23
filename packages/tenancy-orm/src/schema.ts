import { Configuration, registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

/** The value at `path` of the resolved configuration, where the tenancy-orm schemas filled the defaults. */
export function tenancySetting<T>(path: readonly string[]): T {
  const configuration = DI.get(Configuration);
  if (!configuration) throw new InvalidOperation(`tenancy-orm: ${path.join('.')} is read before the configuration resolved`);
  return configuration.get<T>([...path]);
}

// The validator coerces types: `column` lists boolean so that `false` is not coerced to a string, and `not` refuses
// `true`, which `anyOf` would coerce to the valid name "true".
export const TENANCY_ORM_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/tenancy-orm.configuration.schema.json',
  $configurationModule: 'tenancy.orm',
  description: 'Tenant isolation in the ORM (tenancy.orm.*)',
  type: 'object',
  properties: {
    isolation: { enum: ['row', 'schema'], default: 'row' },
    column: { type: ['string', 'boolean'], pattern: '^[A-Za-z_][A-Za-z0-9_]*$', not: { const: true }, default: 'tenant_id' },
    rls: { type: 'boolean', default: false },
    rlsBypassRole: { type: 'string', minLength: 1 },
    maxOpenPlacements: { type: 'integer', minimum: 1, default: 200 },
    idleCloseMs: { type: 'integer', minimum: 0, default: 300000 },
    pool: {
      type: 'object',
      default: {},
      properties: {
        Min: { type: 'integer', minimum: 0, default: 0 },
        Max: { type: 'integer', minimum: 1, default: 2 },
        IdleTimeout: { type: 'integer', minimum: 0, default: 10000 },
        // No default: unset, the base connection's Pool.AcquireTimeout applies.
        AcquireTimeout: { type: 'integer', minimum: 0 },
      },
    },
  },
};

registerConfigurationSchemaAtImport(TENANCY_ORM_CONFIGURATION_SCHEMA);

/** Registers the tenancy.orm schema again at boot: DI.clearCache() drops the registration made at import. */
@Injectable(Bootstrapper)
export class TenancyOrmConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(TENANCY_ORM_CONFIGURATION_SCHEMA);
  }
}
