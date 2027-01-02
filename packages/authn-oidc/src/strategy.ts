import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, ExternalLinkingSwitches, ExternalSubject, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { OptionsSchema } from '@spinajs/configuration';
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { isPlainObject } from '@spinajs/util';

import type { OidcStrategyName } from './contracts.js';
import { decodeFlow, sessionBindingOf } from './flow/cookie.js';
import type { OidcFlow } from './flow/cookie.js';
import type { OidcCallbackQuery, OidcCallbackResult, OidcProvider } from './provider.js';
import { OidcProviders } from './providers.js';

/** The ID token of a login, for its logout: the core answers a session and no data of the strategy. */
export interface OidcTokenCapture {
  idToken?: string;
}

/** What the callback route passes as `Credentials.payload` of kind 'external'. */
export interface OidcCallbackPayload {
  /** The raw flow cookie value. */
  readonly flow: string;
  readonly query: OidcCallbackQuery;
  /** Filled by the strategy with the ID token to keep for logout; the callback route reads it after a successful login. */
  readonly capture?: OidcTokenCapture;
}

const QUERY_KEYS = ['code', 'state', 'iss', 'error'] as const;

/** Only string members the callback uses; anything else in a hostile payload reads as absent. */
function queryOf(v: unknown): OidcCallbackQuery | null {
  if (!isPlainObject(v)) return null;
  const out: Record<string, string> = {};
  for (const k of QUERY_KEYS) {
    const x = v[k];
    if (x === undefined) continue;
    if (typeof x !== 'string') return null;
    out[k] = x;
  }
  return out;
}

const FAILED: StrategyOutcome = { ok: false, reason: 'invalid_credentials' };
const UNSUPPORTED: StrategyOutcome = { ok: false, reason: 'unsupported_credentials' };

const NAME_PREFIX = 'oidc:';

/**
 * `oidc:<name>`: verifies an OIDC callback (state, code, ID token, userinfo) of the provider `authn.oidc.providers.<name>`
 * and answers the mapped external subject. AuthnService links, provisions and issues the session, and runs the
 * `authn.login.identified` hooks. One is built for each `authn.strategies` entry `{ name: 'oidc:<name>', service: 'OidcStrategy' }`.
 */
@Injectable(AuthenticationStrategy)
@NewInstance()
@OptionsSchema({ type: 'object', required: ['name'], properties: { name: { type: 'string', pattern: `^${NAME_PREFIX}` } } })
export class OidcStrategy extends AuthenticationStrategy {
  public readonly name: OidcStrategyName;
  public readonly kinds: readonly string[] = Object.freeze(['external']);
  public readonly interactive = true;

  public provider: OidcProvider;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  constructor(entry: { readonly name: OidcStrategyName }) {
    super();
    this.name = entry.name;
  }

  /** Fails the start for a name that is not in `authn.oidc.providers`. */
  public async resolve(): Promise<void> {
    this.provider = this.Providers.provider(this.name.slice(NAME_PREFIX.length));
    await super.resolve();
  }

  /** Only this provider's external credentials. */
  public accepts(c: Credentials): boolean {
    try {
      return isPlainObject(c) && c.kind === 'external' && c.provider === this.name;
    } catch {
      return false;
    }
  }

  /** No account is known before verification, and a per-provider key would let one client slow every login (D17); the core adds the ip key. */
  public throttleKeys(): readonly ThrottleKey[] {
    return [];
  }

  /**
   * A login callback, or with purpose 'reauth' the callback of a reauth flow started by `ctx.session`. A re-authentication
   * uses no linking switch: the core accepts only a subject already linked to the session's identity. A failed check is an
   * outcome; an error of the provider or of the nonce store is thrown, and the core audits it as `strategy_error` with its class.
   */
  public async verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome> {
    const input = this.callbackOf(c);
    if (input === null) return UNSUPPORTED;
    const reauth = ctx.purpose === 'reauth';
    if (input.flow === null || input.flow.m !== (reauth ? 'reauth' : 'login')) return FAILED;
    if (reauth && (ctx.session === undefined || input.flow.h !== sessionBindingOf(ctx.session.id))) return FAILED;
    let done: OidcCallbackResult;
    try {
      done = await this.provider.complete(input.flow, input.query, ctx.now);
    } catch (err) {
      if (err instanceof AuthenticationFailed) return FAILED;
      throw err;
    }
    if (input.capture && done.idToken !== undefined) input.capture.idToken = done.idToken;
    return { ok: true, external: done.external, method: 'oidc' };
  }

  /** The provider's own linking switches: the core links or provisions only with these and authn.linking both on. Off for another provider. */
  public linkingFor(external: ExternalSubject): ExternalLinkingSwitches {
    return external.provider === this.name ? this.provider.options.linking : { jit: false, byVerifiedEmail: false };
  }

  protected callbackOf(c: Credentials): { flow: OidcFlow | null; query: OidcCallbackQuery; capture?: OidcTokenCapture } | null {
    try {
      if (!this.accepts(c)) return null;
      const payload = (c as { payload?: unknown }).payload;
      if (!isPlainObject(payload)) return null;
      const query = queryOf(payload.query);
      if (query === null) return null;
      return { flow: decodeFlow(payload.flow), query, ...(isPlainObject(payload.capture) ? { capture: payload.capture } : {}) };
    } catch {
      return null;
    }
  }
}
