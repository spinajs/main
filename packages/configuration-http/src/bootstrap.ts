import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerAccessResource } from '@spinajs/authz-orm';
import { DbConfig } from '@spinajs/configuration-db-source';

/**
 * The `@Model('configuration')` of `DbConfig` only names the table; this registers it as the `configuration` access
 * resource, so lists of it go through `.accessible('configuration:read')` and single entries are checked before use.
 */
@Injectable(Bootstrapper)
export class ConfigurationHttpBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerAccessResource(DbConfig, 'configuration');
  }
}
