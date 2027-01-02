import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

/** The policy stores `authz.<model>.stores` may name (design §8.3). */
export const ABAC_STORE_NAMES = Object.freeze(['ConfigPolicyStore', 'DbPolicyStore'] as const);
export type AbacStoreName = (typeof ABAC_STORE_NAMES)[number];
export const ABAC_DEFAULT_STORES: readonly AbacStoreName[] = Object.freeze(['ConfigPolicyStore'] as const);
/** How often an AbacModel compares its stores' versions with its last load (`authz.<model>.cache.policiesCheckSeconds`). */
export const DEFAULT_POLICIES_CHECK_SECONDS = 60;

// A literal, so the compiler can read it. The model checks each policy when it loads it, because it compiles their conditions.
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
    // Refused, not ignored, so policies never move to another database unnoticed.
    connection: { not: {}, description: 'Removed in 4.0: name the connection in db.Aliases.authz.' },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_ABAC_CONFIGURATION_SCHEMA);
