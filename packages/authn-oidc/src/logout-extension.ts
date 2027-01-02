import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { errorClassOf } from '@spinajs/exceptions';
import '@spinajs/authn-http/register-schema';
import type { Session } from '@spinajs/authn/contracts';
import { AuthnLogoutExtension, publicOriginOf } from '@spinajs/authn-http';
import { isTrustedPeer, requestProxyTrust } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';

import { OIDC_ID_TOKEN_KEY } from './id-token-key.js';
import { checkedRequestOrigin } from './origin.js';
import { OidcProviders } from './providers.js';

export { OIDC_ID_TOKEN_KEY };

/** `logout.postLogoutRedirectUri`, else `/` on the origin of the provider's `redirectUri`, else on `origin`. */
function postLogoutRedirectOf(options: { readonly logout: { readonly postLogoutRedirectUri: string | null }; readonly redirectUri: string | null }, origin: string | undefined): string | undefined {
  if (options.logout.postLogoutRedirectUri !== null) return options.logout.postLogoutRedirectUri;
  // The registered redirectUri names the app's origin; the request's comes from Host, which the client chooses.
  const base = options.redirectUri === null ? origin : new URL(options.redirectUri).origin;
  return base === undefined ? undefined : `${base}/`;
}

/**
 * Sends the browser to the provider's end_session_endpoint after `POST /auth/logout` revoked an OIDC session (OpenID
 * Connect RP-Initiated Logout 1.0).
 */
@Injectable(AuthnLogoutExtension)
export class OidcLogoutExtension extends AuthnLogoutExtension {
  @Logger('authn-oidc')
  protected Log: Log;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  public async afterLogout(session: Session, req: Request): Promise<{ readonly redirect?: string } | void> {
    const redirect = await this.endSessionUrl(session, this.originOf(req));
    return redirect === undefined ? undefined : { redirect };
  }

  /**
   * The URL that ends the provider's session, undefined when there is none to end.
   *
   * @param origin - the app's origin as the client sees it, for the default post_logout_redirect_uri of a provider
   * without `redirectUri`; a provider with one takes the origin of its `redirectUri`. Without either (and without the
   * provider's `logout.postLogoutRedirectUri`) the URL has no post_logout_redirect_uri: the provider still ends its
   * session and shows its own page.
   */
  protected async endSessionUrl(session: Session, origin: string | undefined): Promise<string | undefined> {
    const external = session.facts.external;
    const strategy = external === undefined ? undefined : [...this.Providers.strategies().values()].find((s) => s.name === external.provider);
    const discovery = strategy?.provider.discovery;
    if (strategy === undefined || external === undefined || discovery === null || discovery === undefined) return undefined;

    let endpoint: string | undefined;
    try {
      endpoint = (await discovery.metadata()).end_session_endpoint;
    } catch (err) {
      this.Log.warn({ provider: strategy.name, errorName: errorClassOf(err) }, 'authn-oidc: no logout redirect for ${provider}, its discovery failed: ${errorName}');
      return undefined;
    }
    if (endpoint === undefined) return undefined;

    const url = new URL(endpoint);
    url.searchParams.set('client_id', strategy.provider.options.clientId);
    const postLogout = postLogoutRedirectOf(strategy.provider.options, origin);
    if (postLogout !== undefined) url.searchParams.set('post_logout_redirect_uri', postLogout);
    if (external.sid !== undefined) url.searchParams.set('logout_hint', external.sid);
    const idToken = session.get(OIDC_ID_TOKEN_KEY);
    if (idToken !== undefined) url.searchParams.set('id_token_hint', idToken);
    return url.toString();
  }

  /** `authn.http.publicOrigin` when set; else the request's origin, undefined when it is no valid origin. */
  protected originOf(req: Request): string | undefined {
    const configured = publicOriginOf(this.PublicOrigin);
    if (configured !== undefined) return configured;

    const socket = req.socket as { encrypted?: boolean; remoteAddress?: string };
    const trust = requestProxyTrust(req);
    return checkedRequestOrigin(
      { encrypted: socket.encrypted === true, peer: socket.remoteAddress, host: req.get('host'), forwardedProto: req.get('x-forwarded-proto'), forwardedHost: req.get('x-forwarded-host') },
      (peer) => isTrustedPeer(trust, peer),
    );
  }
}
