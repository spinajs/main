import { Bootstrapper, Injectable } from '@spinajs/di';
import { importIfInstalled } from '@spinajs/util';

/** Loads `@spinajs/authz-http/authn` when the optional peer `@spinajs/authn` is installed, so its session-end sink is registered. */
@Injectable(Bootstrapper)
export class AuthzHttpAuthnBootstrapper extends Bootstrapper {
  public async bootstrap(): Promise<void> {
    await importIfInstalled('@spinajs/authn', () => import('./authn/index.js'));
  }
}
