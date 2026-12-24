import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { registerConfigurationSchema } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';

/** Registers the authn schema for this package: DI.clearCache() drops the registration made at import. */
@Injectable(Bootstrapper)
export class AuthnOrmConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHN_CONFIGURATION_SCHEMA);
  }
}
