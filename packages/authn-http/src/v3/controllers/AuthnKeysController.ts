import { Autoinject, LazyInject } from '@spinajs/di';
import { BaseController, BasePath, Body, Del, Get, MountWhen, Ok, Param, Policy, Post, Public } from '@spinajs/http';
import { KeyRegistry } from '@spinajs/authn/contracts';
import type { KeyChallengeResult, Session } from '@spinajs/authn/contracts';

import { ActiveSession, ClientContext } from '../../args/authn.js';
import { AuthnKeyChallengeBody, AuthnKeyLoginBody, AuthnKeyRegisterBody, KID_PARAM } from '../../dto/keys.js';
import {
  challengeAnswer,
  challengeThrottled,
  invalidKey,
  invalidKeyExpiry,
  invalidKeyName,
  invalidKid,
  invalidProof,
  invalidPurpose,
  keyEntry,
  keyNotFound,
  keyRequestOf,
  registerRefusal,
  unknownKeyField,
} from '../../keys/fields.js';
import { refused } from '../../policies/v3/errors.js';
import { freshAuthOrAnswer } from '../../policies/v3/fresh-auth.js';
import { authenticatedPrincipal, isSessionPrincipal } from '../../policies/v3/principal.js';
import { activeSession } from '../../policies/v3/session-state.js';
import { OnInvalidInput, byField, unknownField } from '../../validation/answers.js';
import { IpThrottle } from '../../middleware/ip-throttle.js';
import { AuthnRateLimit, AuthnSessionRateLimit } from '../../rate-limits.js';
import { failedLogin, throttledLogin, uniformFailure } from '../../validation/login.js';
import type { AuthnClientContext } from '../client.js';
import { contextOf } from '../context.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../index.js';
import { LoginAnswers } from '../login-answers.js';
import { NO_STORE } from '../responses.js';

/**
 * The session of a user who asks for a register challenge: the rules of the `/user/keys` policies, checked here because
 * the route is public for a login challenge.
 */
function registeringSession(client: AuthnClientContext): Session {
  const principal = authenticatedPrincipal(client);
  if (!isSessionPrincipal(principal)) throw refused('session_required', 'this route needs a session, not a per-request credential');
  if (principal.authn?.impersonator !== undefined) throw refused('impersonating', 'this route cannot be used while impersonating another user');
  return activeSession(client.session, 'user');
}

/**
 * Public keys over the KeyRegistry contract (design §22.10, §22.11; A02, A13, A17). Off (404) while no KeyRegistry is
 * registered or authn.keys names no audience (`KeyRoutesOn`). The `/user/keys` routes act on the keys of the caller's
 * own session: a token or key caller gets 403 `session_required` (no credential manages keys), an impersonation 403
 * `impersonating`, an anonymous caller or a pending session 401. Every answer carries no-store.
 *
 * Clients sign challenges as authn-keys documents: the UTF-8 bytes of `spinajs-key-<purpose>:<nonce>:<audience>`, the
 * raw signature as base64url, the challenge named by its `id` unchanged. One key on the wire: `{ kid, name, alg, jwk,
 * thumbprint, scope, createdAt, expiresAt, lastUsedAt, revokedAt, revoked, expired }`, instants ISO 8601 to the second,
 * absent values null, the public JWK members only.
 * @tags Keys
 */
@BasePath('/')
// Without an audience, read as authn-keys reads it, no challenge can be issued or verified.
@MountWhen((container, config) => container.hasRegistered(KeyRegistry) && !!(config.get<string | null>('authn.keys.challenge.audience') ?? config.get<string | null>('authn.keys.assertion.audience')))
export class AuthnKeysController extends BaseController {
  @LazyInject(KeyRegistry)
  protected Keys!: Promise<KeyRegistry>;

  @Autoinject(LoginAnswers)
  protected Answers!: LoginAnswers;

  /**
   * List own keys
   * Every key of the caller, revoked and expired ones included and marked.
   * @returns {AuthnKeyEntry[]} The own keys
   * @security cookieAuth
   */
  @Get('user/keys')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  public async list(@ActiveSession({ identity: 'user' }) session: Session) {
    const records = await (await this.Keys).list(session.identity);
    const now = new Date();
    return new Ok(
      records.map((r) => keyEntry(r, now)),
      { Headers: [NO_STORE] },
    );
  }

  /**
   * Register a key
   * Body `{ jwk, proof: { challengeId, signature }, kid?, name?, expiresAt?, reauthPassword? }`: an Ed25519 or P-256
   * public JWK and its signature over a register challenge this user asked for (POST /auth/keys/challenge). Needs fresh
   * auth: a login within authn.freshAuth.maxAgeSeconds or the account password in `reauthPassword`, verified for this
   * request only. Answers the key. 400 `invalid_key`, `invalid_kid`, `invalid_name`, `invalid_expiry`, `invalid_scope`
   * or `invalid_proof` (also a used, expired or foreign challenge), `invalid_field` for another unknown field; 409
   * `key_taken` when the kid or the key is registered already; 403 `fresh_auth_required` for a stale session without
   * the password, `fresh_mfa_required` under authn.freshAuth.requireMfa; a wrong or throttled password, or one that is
   * no string, the login failure body without Retry-After. The body is checked before fresh auth, so a
   * malformed one costs no re-authentication.
   * @returns {AuthnKeyEntry} The registered key
   * @response 400 {AuthnError} invalid_key, invalid_kid, invalid_name, invalid_expiry, invalid_scope or invalid_proof
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_auth_required, fresh_mfa_required, session_required or impersonating
   * @response 409 {AuthnError} key_taken
   * @security cookieAuth
   */
  @Post('user/keys')
  @AuthnSessionRateLimit('keys')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ reauthPassword: uniformFailure, jwk: invalidKey, kid: invalidKid, name: invalidKeyName, expiresAt: invalidKeyExpiry, proof: invalidProof }, unknownKeyField))
  public async register(@Body({ required: true, sensitive: ['reauthPassword'] }) body: AuthnKeyRegisterBody, @ActiveSession({ identity: 'user' }) session: Session, @ClientContext() client: AuthnClientContext) {
    const fresh = await freshAuthOrAnswer(this._container, client, body.reauthPassword);
    if ('answer' in fresh) return fresh.answer;
    const parsed = keyRequestOf(body, new Date());
    if ('answer' in parsed) return parsed.answer;
    const result = await (await this.Keys).register({ ...parsed.key, owner: { type: 'user', id: session.identity.id } }, contextOf(client, 'request', session.handle));
    if (!result.ok) return registerRefusal(result);
    return new Ok(keyEntry(result.key, new Date()), { Headers: [NO_STORE] });
  }

  /**
   * Revoke an own key
   * The key fails on its next request. 404 `key_not_found` for any kid that is not a key of the caller, whoever owns
   * it; revoking a revoked key of the caller changes nothing.
   * @response 404 {AuthnError} key_not_found
   * @security cookieAuth
   */
  @Del('user/keys/:kid')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(keyNotFound)
  public async revoke(@Param(KID_PARAM) kid: string, @ActiveSession({ identity: 'user' }) session: Session, @ClientContext() client: AuthnClientContext) {
    const revoked = await (await this.Keys).revoke(session.identity, kid, contextOf(client, 'request', session.handle));
    if (!revoked) return keyNotFound();
    return new Ok(null, { Headers: [NO_STORE] });
  }

  /**
   * Key challenge
   * Body `{ purpose: 'login', kid }` (anonymous) or `{ purpose: 'register' }` (the caller's own full session, the
   * challenge bound to its user). Answers `{ id, nonce, expiresAt }`. A login challenge for an unknown kid looks the
   * same as one for a known kid (A02); login challenges count against the client ip, and a throttled one answers 429
   * with Retry-After. Register challenges count against nothing here: each throttle flow (login, mfa, reset, reauth)
   * is a budget of the owner's own, which a burst of challenges would spend; the route's rate limit caps it per ip.
   * 400 `invalid_purpose`, `invalid_kid`.
   * @returns {AuthnKeyChallenge} The challenge to sign
   * @response 400 {AuthnError} invalid_purpose or invalid_kid
   * @security []
   */
  @Post('auth/keys/challenge')
  @Public('a login challenge is for anyone; a register one answers 401 itself without a session')
  @AuthnRateLimit('keysChallenge', challengeThrottled)
  @IpThrottle('login', challengeThrottled)
  @OnInvalidInput(byField({ purpose: invalidPurpose, kid: invalidKid }, unknownField))
  public async challenge(@Body({ required: true }) body: AuthnKeyChallengeBody, @ClientContext() client: AuthnClientContext) {
    const registry = await this.Keys;
    let result: KeyChallengeResult;
    if (body.purpose === 'register') {
      const session = registeringSession(client);
      result = await registry.challenge({ purpose: 'register', owner: { type: 'user', id: session.identity.id } }, contextOf(client, 'request', session.handle));
    } else {
      result = await registry.challenge({ purpose: 'login', kid: body.kid! }, contextOf(client, 'login'));
    }
    if (!result.ok) return challengeThrottled(result.retryAfterSeconds);
    return challengeAnswer(result.challenge);
  }

  /**
   * Key login
   * Body `{ keyId, challengeId, signature }`: the key's signature over a login challenge for it. Logs in as POST
   * /auth/login does: ends a session the caller already holds, sets the session cookie and answers the principal
   * summary with the login extensions. Key logins ask for no MFA step under the default MFA policy (a key challenge
   * proves possession); a policy that asks for one gets 200 `{ MfaRequired: [steps] }` with the pending session cookie.
   * Any failure: 401 with the login failure body, plus Retry-After when throttled.
   * @returns {AuthnLoginAnswer} The principal summary, or the pending answer when MFA is required
   * @response 401 {AuthnFailure} The login failed (Retry-After when throttled)
   * @security []
   */
  @Post('auth/keys/login')
  @Public('anyone may try to sign in; the credentials are the guard')
  @AuthnRateLimit('keysLogin', throttledLogin)
  @IpThrottle('login', throttledLogin)
  @OnInvalidInput(failedLogin)
  public async login(@Body({ required: true }) body: AuthnKeyLoginBody, @ClientContext() client: AuthnClientContext) {
    return this.Answers.completeLogin(client, { kind: 'key-challenge', keyId: body.keyId, challengeId: body.challengeId, signature: body.signature });
  }
}
