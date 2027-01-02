import { Autoinject, Injectable } from '@spinajs/di';
import { Config, Configuration, isDevOrTestEnv } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import '../register-schema.js';
import { CsrfGuard, HTTP_STATUS_CODE, CSRF_REFUSED_BODY, RawJsonResponse, ServerMiddleware, parseOrigin } from '@spinajs/http';
import type { OriginRefusal, Request, Response } from '@spinajs/http';
import { authnAppEnv } from '@spinajs/authn/env';
import { Log, Logger } from '@spinajs/log';
import { truncate } from '@spinajs/util';

import { SessionCookies } from '../session-cookie.js';
import { CSRF_REFUSED_EVENT } from './csrf-log.js';

const SHOWN_MAX = 120;

/**
 * The @spinajs/http CsrfGuard with what authn-http knows: the session cookie (bare and `__Host-`) is an ambient
 * cookie, the own origin follows the trust RealIp stored (AuthnRealIp: authn.http.trustProxy), and refusals are logged. Replaces the plain CsrfGuard.
 */
@Injectable(ServerMiddleware)
export class CsrfOriginGuard extends CsrfGuard {
  @Autoinject(SessionCookies)
  protected Cookies!: SessionCookies;

  // Read only to refuse it: an app that switched its guard off or listed its origins here must not start with other rules.
  @Config('authn.http.csrf')
  protected MovedSettings: unknown;

  // An injected Configuration: authnAppEnv reads its Env for the rule "no env named", which @Config cannot express.
  @Autoinject(Configuration)
  protected Configuration!: Configuration;

  @Logger('authn-http')
  protected Log!: Log;

  protected ambientCookies(): readonly string[] {
    return [...super.ambientCookies(), ...this.Cookies.names];
  }

  /**
   * Request headers are client input: only a well-formed origin is logged, never cookies. How many of these lines are
   * written is left to `logger.filters` (CSRF_REFUSAL_LOG_FILTERS, shipped in the package config).
   */
  protected refuse(_reason: OriginRefusal, req: Request): Response {
    const { origin, 'sec-fetch-site': fetchSite } = req.headers;
    const site = typeof fetchSite === 'string' && /^[a-z-]{1,16}$/.test(fetchSite) ? fetchSite : 'absent';
    const shown = origin === undefined ? `none (Sec-Fetch-Site ${site})` : (parseOrigin(origin) ?? 'malformed');
    this.Log.warn(
      { event: CSRF_REFUSED_EVENT, origin: truncate(shown, SHOWN_MAX), ownOrigin: truncate(this.ownOrigin(req) ?? 'unknown (no usable Host)', SHOWN_MAX), allowedOriginsKey: 'http.csrf.allowedOrigins' },
      'CsrfOriginGuard refused a request: Origin ${origin}, own origin ${ownOrigin}. ' +
        'Behind a proxy set authn.http.trustProxy (or http.trustProxy) so the own origin comes from X-Forwarded-Proto/-Host, or list the origin in ${allowedOriginsKey}.',
    );
    return new RawJsonResponse(HTTP_STATUS_CODE.FORBIDDEN, CSRF_REFUSED_BODY);
  }

  public async resolve(): Promise<void> {
    if (this.MovedSettings !== undefined) {
      throw new InvalidOption(
        'authn.http.csrf is not read any more: move its enabled to http.csrf.enabled and its allowedOrigins to http.csrf.allowedOrigins, and delete its unauthenticatedRoutes (every request of a browser is checked)',
      );
    }
    this.checkSameSiteNone();
    await super.resolve();
  }

  /**
   * With SameSite=None browsers send the session cookie on cross-site requests, so the origin check is the only CSRF
   * defence, and a cross-site embed needs its origin listed anyway.
   */
  private checkSameSiteNone(): void {
    if (this.Cookies.sameSite !== 'none' || isDevOrTestEnv(authnAppEnv(this.Configuration))) return;
    if (this.enabled() && this.allowedOrigins().size > 0) return;
    throw new InvalidOption(
      'authn.session.cookie.sameSite is none, so browsers send the session cookie on cross-site requests: keep the CSRF guard on (http.csrf.enabled) and list the cross-site origins that use the session in http.csrf.allowedOrigins, or use SameSite strict or lax',
    );
  }
}
