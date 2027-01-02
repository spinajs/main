import { Autoinject, Injectable } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Principal } from '@spinajs/authn/contracts';
import { AUTHENTICATION_FAILED, SocketPrincipalSource } from '@spinajs/http-socket';
import type { ISocketHandshake, ISocketRevalidation } from '@spinajs/http-socket';

import { SessionPrincipalResolver } from '../resolvers/session.js';
import { SessionCookies } from '../session-cookie.js';
import { addressOf, contextOf } from '../v3/client.js';

/**
 * The browser session cookie as a socket principal: AuthnMiddleware's restore and SessionPrincipalResolver for a handshake.
 * Order 40, before AuthnCredentialSource ( 50 ): an active session wins over bearer credentials, as in http. A pending
 * session, or an unknown, ended or forged cookie, gives null, so a bearer token is still tried ( SR-07 ); an active
 * session that gives no principal refuses the handshake, as http tries no bearer credentials beside it. http-socket
 * refuses a cross-site handshake before any source runs ( SR-12 ). Revalidation reads the session again and slides
 * it only for client activity, so logout, revocation, an id rotation or the idle timeout of an idle socket closes it.
 */
@Injectable(SocketPrincipalSource)
export class SessionSocketPrincipalSource extends SocketPrincipalSource {
  public readonly name = 'session';
  public readonly order = 40;

  @Autoinject(SessionIssuer, { optional: true })
  protected Sessions: SessionIssuer | undefined;

  @Autoinject(SessionPrincipalResolver)
  protected Resolver!: SessionPrincipalResolver;

  @Autoinject(SessionCookies)
  protected Cookies!: SessionCookies;

  public async authenticate(handshake: ISocketHandshake, check?: ISocketRevalidation): Promise<Principal | null> {
    // inert until the 3.0 session layer is registered, as AuthnCredentialSource is without an AuthnService
    if (!this.Sessions) {
      return null;
    }

    const rawId = this.Cookies.fromHandshake(handshake);
    if (rawId === null) {
      return null;
    }

    // A re-check without client activity is no use of the session, so an idle socket still ends at the idle timeout.
    const session = check && !check.active ? await this.Sessions.peek(rawId) : await this.Sessions.restore(rawId);
    if (!session) {
      this.Cookies.warnNoLiveSession(rawId, handshake.address);
      return null;
    }

    const principal = await this.Resolver.principalOfSession(session, this.context(handshake));
    if (principal === null && session.handle.state === 'active') {
      throw new AuthenticationFailed(AUTHENTICATION_FAILED);
    }

    return principal;
  }

  protected context(handshake: ISocketHandshake): AuthnContext {
    return contextOf(addressOf(handshake.address, handshake.headers['user-agent']), 'request');
  }
}
