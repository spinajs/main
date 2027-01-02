import type { AuthnContext, Session } from '@spinajs/authn/contracts';

/**
 * Registered with Array.ofType. `POST /auth/logout` calls every extension after it revoked the session; the first
 * redirect any of them answers sends the browser on (303), or is reported as `{ endSession }` to a script (200).
 */
export abstract class AuthnLogoutExtension {
  /**
   * Runs after the session is revoked; the first redirect wins.
   *
   * @param origin - the app's origin as the client sees it: `authn.http.publicOrigin`, else the one of the request.
   * undefined when that is no valid origin.
   */
  abstract afterLogout(session: Session, ctx: AuthnContext, origin: string | undefined): Promise<{ readonly redirect?: string } | void>;
}
