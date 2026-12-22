import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

export const AUDIT_AUTHN_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.authn.configuration.schema.json',
  $configurationModule: 'audit.authn',
  description: 'Recording of authentication events by @spinajs/audit-authn (audit.authn.*).',
  type: 'object',
  additionalProperties: false,
  properties: {
    trail: { type: 'string', minLength: 1, default: 'security', description: "The audit trail authentication events are recorded in (audit.trails.<name>); default 'security', which writes to the log with identifiers hashed." },
  },
};

registerConfigurationSchemaAtImport(AUDIT_AUTHN_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class AuditAuthnConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_AUTHN_CONFIGURATION_SCHEMA);
  }
}
