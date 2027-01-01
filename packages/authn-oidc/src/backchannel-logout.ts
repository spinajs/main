import { createHash } from 'node:crypto';
import { IdentityLinkStore, NonceStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { hookView } from '@spinajs/authn/hooks';
import { Autoinject, PerChildInstance } from '@spinajs/di';
import { errorClassOf } from '@spinajs/exceptions';
import { Hooks } from '@spinajs/hooks';
import { HTTP_STATUS_CODE, Json, NO_STORE } from '@spinajs/http';
import type { Response } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';

import { AUTHN_LOGOUT_BACKCHANNEL } from './hooks.js';
import { OidcProviders } from './providers.js';
import type { OidcStrategy } from './strategy.js';
import { isPlainObject } from './support.js';
import { validateLogoutToken } from './token/logout-token.js';
import type { LogoutTokenClaims, LogoutTokenRules } from './token/logout-token.js';

// Json, not Ok and BadRequestResponse: section 2.8 fixes the body, whatever the provider's Accept header says.
const logoutDone = (): Response => new Json(undefined, { Headers: [NO_STORE] });
export const logoutInvalid = (): Response => new Json({ error: 'invalid_request' }, { StatusCode: HTTP_STATUS_CODE.BAD_REQUEST, Headers: [NO_STORE] });

/** NonceStore keys are at most 160 chars: the jti goes in hashed, with the issuer that minted it. */
const jtiKey = (provider: string, iss: string, jti: string): string => `oidc-logout:${createHash('sha256').update(`${provider}\0${iss}\0${jti}`).digest('hex')}`;

/**
 * `POST /auth/oidc/:provider/backchannel-logout` (OpenID Back-Channel Logout 1.0). A token with `sid` ends the sessions
 * of that IdP session; one with only `sub` ends every session of the identity linked to that subject, impersonations
 * included. A valid token that matches no session still answers 200.
 */
@PerChildInstance()
export class OidcBackchannelLogout {
  @Logger('authn-oidc')
  protected Log: Log;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Autoinject(SessionIssuer)
  protected Sessions: SessionIssuer;

  /** Finds the identity of a logout token that names only a `sub`. */
  @Autoinject(IdentityLinkStore)
  protected Links: IdentityLinkStore;

  /** Claims each logout token's jti once. */
  @Autoinject(NonceStore)
  protected Nonces: NonceStore;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  /**
   * `form` is the parsed application/x-www-form-urlencoded body; 200 on success, 400 `{ error: 'invalid_request' }`
   * otherwise (section 2.8). `ctx` is the context the `authn.logout.backchannel` hooks see.
   */
  public async receive(provider: string, form: unknown, now: Date, ctx: AuthnContext): Promise<Response> {
    const strategy = this.Providers.strategies().get(provider);
    const token = isPlainObject(form) ? form.logout_token : undefined;
    const rules = strategy ? this.rulesOf(strategy, now) : null;
    if (!strategy || rules === null || typeof token !== 'string') return logoutInvalid();

    let claims: LogoutTokenClaims;
    try {
      claims = await validateLogoutToken(token, strategy.provider.jwks!, rules);
    } catch (err) {
      this.warnRefused(provider, err);
      return logoutInvalid();
    }
    try {
      if (!(await this.Nonces.claim(jtiKey(strategy.name, claims.iss, claims.jti), claims.expiresAt, now))) {
        this.warnRefused(provider, new Error('jti replayed'));
        return logoutInvalid();
      }
      await this.revokeHooked(strategy.name, claims, ctx);
    } catch (err) {
      // Only the class: a session, link or nonce store of the app may put anything into the message of its error.
      this.Log.warn({ provider, outcome: 'failed', errorName: errorClassOf(err) }, 'authn-oidc: back-channel logout for ${provider}: ${outcome}: ${errorName}');
      return logoutInvalid();
    }
    return logoutDone();
  }

  /** Null for a provider without an issuer and its JWKS (plain OAuth2): it cannot sign a logout token. */
  protected rulesOf(strategy: OidcStrategy, now: Date): LogoutTokenRules | null {
    const o = strategy.provider.options;
    if (strategy.provider.jwks === null || o.issuer === null) return null;
    return { issuer: o.issuer, issuerAliases: o.issuerAliases, clientId: o.clientId, algorithms: o.algorithms, clockSkewSeconds: o.clockSkewSeconds, now };
  }

  /** The IdP already ended the session, so a hook observes the revocation and cannot keep it (refusable: false). */
  protected async revokeHooked(provider: string, claims: LogoutTokenClaims, ctx: AuthnContext): Promise<void> {
    if (!this.Hooks.has(AUTHN_LOGOUT_BACKCHANNEL)) return this.revoke(provider, claims);
    await this.Hooks.run(AUTHN_LOGOUT_BACKCHANNEL, { provider, ...(claims.sid !== undefined ? { sid: claims.sid } : {}), ctx: hookView(ctx) }, () => this.revoke(provider, claims), { mutable: [], refusable: false });
  }

  protected async revoke(provider: string, claims: LogoutTokenClaims): Promise<void> {
    if (claims.sid !== undefined) {
      await this.Sessions.revokeByExternal(provider, claims.sid);
      return;
    }
    const link = await this.Links.find(provider, claims.sub!);
    if (link) await this.Sessions.revokeAll(link.identity, { includeImpersonations: true });
  }

  /** The error names the check that refused the token. */
  protected warnRefused(provider: string, error: unknown): void {
    this.Log.warn({ provider, outcome: 'refused', error }, 'authn-oidc: back-channel logout for ${provider}: ${outcome}');
  }
}
