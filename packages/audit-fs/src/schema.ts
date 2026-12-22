import { DEFAULT_TRAIL } from '@spinajs/audit';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

const trail = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const access = { type: 'array', minItems: 1, items: { enum: ['read', 'stat', 'list', 'write', 'delete', 'share'] }, default: ['read', 'share'] };
// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key silently.
const closed = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', propertyNames: { enum: Object.keys(properties) }, properties });

export const AUDIT_FS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit.fs.configuration.schema.json',
  $configurationModule: 'audit.fs',
  description: 'File audit configuration (audit.fs.*)',
  ...closed({ trail: { ...trail, default: DEFAULT_TRAIL }, providers: { type: 'object', additionalProperties: closed({ trail, access }), default: {} } }),
};

registerConfigurationSchemaAtImport(AUDIT_FS_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class AuditFsConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_FS_CONFIGURATION_SCHEMA);
  }
}
