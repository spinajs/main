import * as cs from 'cookie-signature';
import type { CookieOptions } from 'express';
import { Config, Configuration, isDevOrTestEnv } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { authnAppEnv } from '@spinajs/authn/env';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { Autoinject, PerChildInstance, SyncService } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { clearCookie, isPublicCookieSecret } from '@spinajs/http';
import type { ICookie, Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { taggedHash } from '@spinajs/util/crypto';

// declares req.storage.ClientIp
import type {} from './api.js';

// Domain-separated and cut short: sha256 of a raw session id is its storage key, which must not reach a log.
export const logHash = (value: string): string => taggedHash('authn-http:log', value, 16);

/** `'auto'` is on unless the app env is development or test. */
type CookieFlag = boolean | 'auto' | 'true' | 'false';

/** `authn.session.cookie`. Keys it does not name go to the response as they are (`domain`, `path`, `priority`, …). */
interface SessionCookieConfig extends Omit<CookieOptions, 'secure'> {
  readonly name: string;
  readonly hostPrefix?: CookieFlag;
  readonly secure?: CookieFlag;
}

/**
 * The session cookie: its name and flags, written for a response and read from a request or a socket handshake. It
 * carries the raw session id, signed with `http.cookie.secret`, and ends with the browser session: the issuer slides the
 * session on the server. A process without a usable secret does not start.
 */
@PerChildInstance()
export class SessionCookies extends SyncService {
  @Config('authn.session.cookie')
  protected Cookie: SessionCookieConfig;

  @Config('http.cookie.secret')
  protected Secret: string;

  // authnAppEnv asks which source named the env, which @Config cannot give: an env nobody named counts as production.
  @Autoinject(Configuration)
  protected Configuration!: Configuration;

  @Logger('authn-http')
  protected Log!: Log;

  protected RelaxedEnv!: boolean;

  public resolve(): void {
    this.RelaxedEnv = isDevOrTestEnv(authnAppEnv(this.Configuration));
    if (!this.Secret) throw new InvalidOption('http.cookie.secret is not set; session cookies cannot be signed');
    if (isPublicCookieSecret(this.Secret)) {
      if (!this.RelaxedEnv) throw new InvalidOption('http.cookie.secret is the public default shipped with @spinajs/http; set a secret of your own');
      this.Log.warn('http.cookie.secret is the public default shipped with @spinajs/http; session cookies can be forged. Set a secret of your own');
    }
    super.resolve();
  }

  public get name(): string {
    return this.flag(this.Cookie.hostPrefix) ? this.names[1] : this.names[0];
  }

  /** The name without and with the `__Host-` prefix. */
  public get names(): readonly [plain: string, prefixed: string] {
    return [this.Cookie.name, `__Host-${this.Cookie.name}`];
  }

  /** The SameSite a browser gets, in lower case; `false`: none is sent. */
  public get sameSite(): 'strict' | 'lax' | 'none' | false {
    const sameSite = this.Cookie.sameSite ?? true;
    // express sends true as Strict
    if (typeof sameSite === 'boolean') return sameSite && 'strict';
    return sameSite.toLowerCase() as 'strict' | 'lax' | 'none';
  }

  /** The cookie of `session`, for the `Coockies` response option. */
  public set(session: SessionHandle): ICookie {
    return this.cookie(session.id);
  }

  /** The expired cookie that removes it from the browser. */
  public clear(): ICookie {
    return clearCookie(this.cookie(''));
  }

  /**
   * The session id a request names; null for no cookie, a bad signature or an empty id. cookie-parser verifies the `s:`
   * form into `signedCookies` (false: a bad signature) and leaves the raw form in `cookies`, which is verified here. A
   * parser without a secret leaves the `s:` form there too; it is refused.
   */
  public fromRequest(req: Request): string | null {
    const ip = req.storage.ClientIp;
    const raw: unknown = req.cookies?.[this.name];
    if (typeof raw === 'string' && raw !== '') return this.verified(raw, ip);
    const parsed: unknown = req.signedCookies?.[this.name];
    if (parsed === false) this.warnForged(undefined, ip);
    return typeof parsed === 'string' && parsed !== '' ? parsed : null;
  }

  /** `fromRequest` for a socket handshake: no parser has verified its cookies, so both forms are verified here. */
  public fromHandshake(handshake: { readonly cookies: Readonly<Record<string, string>>; readonly address?: string }): string | null {
    const value = handshake.cookies[this.name];
    return value ? this.verified(value.startsWith('s:') ? value.slice(2) : value, handshake.address) : null;
  }

  /** Logs that `id`, read from a cookie, restored no session. */
  public warnNoLiveSession(id: string, ip: unknown): void {
    this.Log.warn({ session: logHash(id), ip }, 'Session cookie names no live session (expired or unknown): session ${session}, ip ${ip}');
  }

  private cookie(value: string): ICookie {
    const { name: _name, hostPrefix, ...configured } = this.Cookie;
    // The fixed options come last, so no configured one weakens the cookie.
    const options: CookieOptions = { ...configured, httpOnly: true, secure: this.flag(configured.secure), sameSite: this.sameSite, maxAge: undefined, signed: true };
    if (this.flag(hostPrefix)) {
      // browsers refuse the prefix without these
      options.secure = true;
      options.path = '/';
      delete options.domain;
    }
    return { Name: this.name, Value: value, Options: options };
  }

  private verified(value: string, ip: unknown): string | null {
    const id = cs.unsign(value, this.Secret);
    if (id === false) this.warnForged(value, ip);
    return id || null;
  }

  private warnForged(value: string | undefined, ip: unknown): void {
    this.Log.warn({ cookie: value === undefined ? undefined : logHash(value), ip }, 'Rejected a session cookie with an invalid signature:${?cookie} cookie ${cookie},${/cookie} ip ${ip}');
  }

  // A value that is no flag counts as on.
  private flag(flag: CookieFlag | undefined): boolean {
    return flag === undefined || flag === 'auto' ? !this.RelaxedEnv : flag !== false && flag !== 'false';
  }
}
