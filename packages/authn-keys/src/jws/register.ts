import { Autoinject, Bootstrapper, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import { JwsSigner } from '@spinajs/authn/contracts';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { isPlainObject } from '@spinajs/util';

import '../register-schema.js';
import { LocalJwsSigner } from './signer.js';
import type { PrivateJwk } from './signer.js';

/** Registers the JwsSigner of `authn.keys.signer` at boot, so the JWKS route and the verifiers' key lookup find it. */
@Injectable(Bootstrapper)
export class AuthnKeysSignerBootstrapper extends Bootstrapper {
  /** `keys` are secret references the configuration resolves to private JWKs as JSON text. */
  @Config('authn.keys.signer')
  protected Signer: { readonly current: string; readonly keys: readonly string[] } | null;

  @Autoinject(Container)
  protected Container: IContainer;

  public async bootstrap(): Promise<void> {
    // Not injected: that would load the configuration while the bootstrappers are being resolved, before any of them ran.
    await this.Container.resolve(Configuration);
    if (!this.Signer) {
      return;
    }

    const { current, keys } = this.Signer;
    let signer: LocalJwsSigner;
    try {
      signer = new LocalJwsSigner(
        keys.map((text, index) => this.privateJwkOf(text, index)),
        { current },
      );
    } catch (e) {
      throw e instanceof InvalidArgument ? new InvalidOption(`authn.keys.signer: ${e.message}`) : e;
    }
    this.Container.register({ ConfiguredJwsSigner: () => signer }.ConfiguredJwsSigner).as(JwsSigner);
  }

  // The error names the position only: the text is a private key.
  private privateJwkOf(text: string, index: number): PrivateJwk {
    let jwk: unknown;
    try {
      jwk = JSON.parse(text);
    } catch {
      jwk = undefined;
    }
    if (!isPlainObject(jwk)) {
      throw new InvalidOption(`authn.keys.signer.keys.${index} does not resolve to a private JWK as a JSON object`);
    }
    return jwk as unknown as PrivateJwk;
  }
}
