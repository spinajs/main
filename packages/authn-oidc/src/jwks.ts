import { createLocalJWKSet, errors, jwtVerify } from 'jose';
import type { CryptoKey, JWTHeaderParameters, JWTPayload } from 'jose';
import { IssuerKeys } from '@spinajs/authn/issuer-keys';
import { AuthenticationFailed, UnexpectedServerError, errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { isFiniteNumber } from '@spinajs/util';

import type { OidcSigningAlgorithm } from './contracts.js';
import type { OidcHttpClient } from './http/client.js';
import { checkedUrl } from './support.js';

const HOUR_MS = 3_600_000;
/** A key set is loaded again after an hour, and while the provider does not answer it is used for a day in all. */
const JWKS_MAX_AGE_MS = HOUR_MS;
const JWKS_STALE_FOR_MS = 23 * HOUR_MS;

/** What both tokens a provider signs, the ID token and the logout token, must meet. */
export interface OidcTokenRules {
  readonly issuer: string;
  readonly issuerAliases: readonly string[];
  readonly clientId: string;
  /** A subset of OIDC_SIGNING_ALGORITHMS: never none, never HMAC. */
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly clockSkewSeconds: number;
  readonly now: Date;
}

export interface VerifiedToken {
  readonly header: JWTHeaderParameters;
  readonly claims: JWTPayload;
}

/** `what` names the check, never the token or a claim. */
export function refuseToken(what: string): never {
  throw new AuthenticationFailed(`authn-oidc: token refused: ${what}`);
}

/** The published signing keys of one provider, and the checks that both of its tokens share. */
export class OidcJwks {
  @Logger('authn-oidc')
  protected Log: Log;

  protected readonly keys = new IssuerKeys<CryptoKey>({
    load: (now) => this.load(now),
    select: createLocalJWKSet,
    maxAgeMs: JWKS_MAX_AGE_MS,
    staleForMs: JWKS_STALE_FOR_MS,
    // Only the class: a client of the app may put the address into the message of its error.
    onFailure: (err) => this.Log.warn({ provider: this.provider, errorName: errorClassOf(err) }, 'authn-oidc: the signing keys of provider ${provider} could not be loaded: ${errorName}'),
  });

  /**
   * @param provider - its name in `authn.oidc.providers`
   * @param uri - the `jwks_uri` of the provider's discovery document
   * @param relaxed - an http JWKS URI allowed (development and test)
   */
  constructor(
    protected readonly provider: string,
    protected readonly uri: (now: number) => Promise<string>,
    protected readonly http: OidcHttpClient,
    protected readonly relaxed: boolean,
  ) {}

  /**
   * Signature, `iss`, `aud`, `iat`, and `exp` and `nbf` when present. Throws AuthenticationFailed for a refused token, and
   * another error when the provider gives no keys.
   */
  public async verify(token: string, r: OidcTokenRules): Promise<VerifiedToken> {
    const { protectedHeader: header, payload: claims } = await jwtVerify(token, (h) => this.keys.key(h, r.now.getTime()), {
      algorithms: [...r.algorithms],
      issuer: [r.issuer, ...r.issuerAliases],
      audience: r.clientId,
      clockTolerance: r.clockSkewSeconds,
      currentDate: r.now,
    }).catch((err: unknown) => {
      // Not as the cause: an error of `jose` can hold the claims.
      if (err instanceof errors.JOSENotSupported) return refuseToken('header not supported');
      if (err instanceof errors.JOSEError) return refuseToken(err.message);
      throw err;
    });
    // `jose` accepts one crit member and further audiences, and checks `iat` only together with a maximum age.
    if (header.crit !== undefined) refuseToken('crit header');
    if (Array.isArray(claims.aud) && !claims.aud.every((a) => a === r.clientId)) refuseToken('aud');
    if (!isFiniteNumber(claims.iat) || claims.iat > r.now.getTime() / 1000 + r.clockSkewSeconds) refuseToken('iat');
    return { header, claims };
  }

  protected async load(now: number): Promise<unknown> {
    const uri = await this.uri(now);
    if (!checkedUrl(uri, { relaxed: this.relaxed, query: true })) {
      throw new UnexpectedServerError(`authn-oidc: the JWKS URI must be an absolute ${this.relaxed ? 'http or https' : 'https'} URL`);
    }
    const { status, json } = await this.http.getJson(uri);
    if (status !== 200) {
      throw new UnexpectedServerError(`authn-oidc: the JWKS answered HTTP ${status}`);
    }
    return json;
  }
}
