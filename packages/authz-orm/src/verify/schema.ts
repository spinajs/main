import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export interface VerifySettings {
  readonly guardAdminWrites: boolean;
  readonly assertions: string;
  readonly onUndecided: 'reject' | 'allow';
  readonly bound: number;
  readonly timeoutMs: number;
}

export const VERIFY_DEFAULTS: VerifySettings = Object.freeze({ guardAdminWrites: false, assertions: 'authz.assertions.js', onUndecided: 'reject', bound: 3, timeoutMs: 10_000 });

export const AUTHZ_VERIFY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-verify.configuration.schema.json',
  $configurationModule: 'authz.verify',
  description: 'Admin-write guard configuration (authz.verify.*)',
  type: 'object',
  properties: {
    guardAdminWrites: { type: 'boolean', default: VERIFY_DEFAULTS.guardAdminWrites },
    assertions: { type: 'string', minLength: 1, default: VERIFY_DEFAULTS.assertions },
    onUndecided: { type: 'string', enum: ['reject', 'allow'], default: VERIFY_DEFAULTS.onUndecided },
    bound: { type: 'integer', minimum: 2, default: VERIFY_DEFAULTS.bound },
    timeoutMs: { type: 'integer', minimum: 1, default: VERIFY_DEFAULTS.timeoutMs },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_VERIFY_CONFIGURATION_SCHEMA);
