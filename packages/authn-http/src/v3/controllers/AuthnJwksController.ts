import { LazyInject } from '@spinajs/di';
import { BaseController, BasePath, BufferResponse, CacheControl, Get, Middleware, MountWhen, Public } from '@spinajs/http';
import { JwsSigner } from '@spinajs/authn/contracts';

import { publicJwkOf } from '../../keys/fields.js';
import { registered } from '../../route-groups.js';

const JWK_SET = 'application/jwk-set+json';

// A verifier caches the set, so it learns a rotated-in key within this time.
const MAX_AGE_SECONDS = 300;

/**
 * The public keys of the JwsSigner as a JWK Set (RFC 7517), for the verifiers of the tokens it signs. Off (404) while
 * no JwsSigner is registered (`authn.keys.signer` is null). Needs no credentials and answers regardless of Accept.
 * @tags Keys
 */
@BasePath('/')
@MountWhen(registered(JwsSigner))
export class AuthnJwksController extends BaseController {
  @LazyInject(JwsSigner)
  protected Signer!: Promise<JwsSigner>;

  /**
   * JSON Web Key Set
   * `{ keys: [...] }`: every key the signer holds, so a key rotated in is published before it signs and a key
   * kept through the token lifetime still verifies. Public members only, cacheable for five minutes.
   */
  @Get('.well-known/jwks.json')
  @Public('serves public keys only')
  @Middleware(CacheControl, MAX_AGE_SECONDS, { public: true })
  public async jwks() {
    const keys = (await (await this.Signer).publicKeys()).map(({ jwk, kid, alg }) => ({ ...publicJwkOf(jwk), kid, alg, use: 'sig' }));
    return new BufferResponse(Buffer.from(JSON.stringify({ keys }), 'utf8'), JWK_SET);
  }
}
