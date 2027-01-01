import { Autoinject, Injectable, LazyInject } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Principal } from '@spinajs/authn/contracts';
import { peekingSessions } from '@spinajs/authn-session';
import { AUTHENTICATION_FAILED, SocketPrincipalSource } from '@spinajs/http-socket';
import type { ISocketHandshake, ISocketRevalidation, SocketRevalidationResult } from '@spinajs/http-socket';

import { SessionPrincipalResolver } from '../resolvers/session.js';
import { SessionCookies } from '../session-cookie.js';
import { clientContext } from '../v3/context.js';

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

  // Lazy: it refuses a missing cookie secret, which a socket app without sessions need not set.
  @LazyInject(SessionCookies)
  protected Cookies!: Promise<SessionCookies>;

  public async authenticate(handshake: ISocketHandshake): Promise<Principal | null> {
    // inert until the 3.0 session layer is registered, as AuthnCredentialSource is without an AuthnService
    if (!this.Sessions) {
      return null;
    }

    const cookies = await this.Cookies;
    const rawId = cookies.fromHandshake(handshake);
    if (rawId === null) {
      return null;
    }

    const session = await this.Sessions.restore(rawId);
    if (!session) {
      cookies.warnNoLiveSession(rawId, handshake.address);
      return null;
    }

    const principal = await this.Resolver.principalOfSession(session, this.context(handshake));
    if (principal === null && session.handle.state === 'active') {
      throw new AuthenticationFailed(AUTHENTICATION_FAILED);
    }

    return principal;
  }

  /**
   * The inherited check. When `check.active` reports a command or an event since the last check ( or a recovery ), the
   * session is restored as an http request restores it, which slides it, up to `http.socket.auth.revalidateMs` after the
   * activity. Otherwise it is only read: sweeps are no user activity, so an idle socket still ends at the idle timeout.
   * Only DefaultSessionIssuer honours `peekingSessions`.
   */
  public revalidate(handshake: ISocketHandshake, principal: Principal, check?: ISocketRevalidation): Promise<SocketRevalidationResult> {
    if (check?.active) {
      return super.revalidate(handshake, principal, check);
    }

    return peekingSessions(() => super.revalidate(handshake, principal, check));
  }

  protected context(handshake: ISocketHandshake): AuthnContext {
    return clientContext(handshake.address, handshake.headers['user-agent'], 'request');
  }
}
