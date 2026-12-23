import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

/** The policy stores `authz.<model>.stores` may name (design §8.3). */
export const ABAC_STORE_NAMES = Object.freeze(['ConfigPolicyStore', 'DbPolicyStore'] as const);
export const ABAC_DEFAULT_STORES: readonly string[] = Object.freeze(['ConfigPolicyStore']);
/** How often an AbacModel compares its stores' versions with its last load (`authz.<model>.cache.policiesCheckSeconds`). */
export const DEFAULT_POLICIES_CHECK_SECONDS = 60;

// Covers the model under its default name only: a model named otherwise reads an unchecked authz.<name>. The model
// checks each policy when it loads it, because it compiles their conditions.
export const AUTHZ_ABAC_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-abac.configuration.schema.json',
  $configurationModule: 'authz.abac',
  description: 'ABAC configuration (authz.abac.*)',
  type: 'object',
  properties: {
    stores: { type: 'array', default: [...ABAC_DEFAULT_STORES], items: { type: 'string', enum: [...ABAC_STORE_NAMES] } },
    policies: { type: 'array', default: [], items: { type: 'object' } },
    cache: {
      type: 'object',
      default: {},
      properties: { policiesCheckSeconds: { type: 'number', minimum: 0, default: DEFAULT_POLICIES_CHECK_SECONDS } },
      // As authz.rbac.cache: coerceTypes would read a null as 0, which turns the check off.
      if: { properties: { policiesCheckSeconds: { const: null } }, required: ['policiesCheckSeconds'] },
      then: { properties: { policiesCheckSeconds: false } },
    },
    // Accepted only so the model's init can refuse it, naming its replacement.
    connection: {},
  },
};

registerConfigurationSchemaAtImport(AUTHZ_ABAC_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class AbacConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHZ_ABAC_CONFIGURATION_SCHEMA);
  }
}
