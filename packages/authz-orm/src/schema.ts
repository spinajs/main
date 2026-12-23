import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

import { AUTHZ_CHANGELOG_CONFIGURATION_SCHEMA } from './changelog/schema.js';
import { AUTHZ_VERIFY_CONFIGURATION_SCHEMA } from './verify/schema.js';

export const AUTHZ_ORM_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-orm.configuration.schema.json',
  $configurationModule: 'authz.orm',
  description: 'ORM authorization configuration (authz.orm.*)',
  type: 'object',
  properties: {
    // The authz domain whose service plans lists and whose stores a delete cleans up.
    domain: { type: 'string', minLength: 1, default: 'root' },
    // The model property that carries `.withAccess()` answers (design §10.3).
    accessField: { type: 'string', minLength: 1, default: '$access' },
    // Refuse a write of an @AccessResource model that no history-keeping WriteObserver records in full.
    // 'null' in the type keeps the validator from coercing null to false (off); the enum then refuses it.
    requireHistory: { type: ['boolean', 'null'], enum: [true, false], default: false },
    // Row level security (`authz:rls`, Postgres): `session` sets the spina.* settings on every transaction; `bypassRole` is the role SYSTEM connects as.
    rls: {
      type: 'object',
      default: {},
      properties: {
        session: { type: 'boolean', default: false },
        bypassRole: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  // A key this schema does not declare is removed at boot, so a misspelt key is never read; until the configuration
  // logs removed keys, a misspelt requireHistory leaves the check off in silence.
  additionalProperties: false,
};

registerConfigurationSchemaAtImport(AUTHZ_ORM_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class AuthzOrmConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHZ_ORM_CONFIGURATION_SCHEMA);
    registerConfigurationSchema(AUTHZ_CHANGELOG_CONFIGURATION_SCHEMA);
    registerConfigurationSchema(AUTHZ_VERIFY_CONFIGURATION_SCHEMA);
  }
}
