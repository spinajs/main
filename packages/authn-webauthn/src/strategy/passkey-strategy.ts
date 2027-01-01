import { Autoinject, Injectable } from '@spinajs/di';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { isPlainObject } from '@spinajs/util';

import { assertionJson } from '../ceremony.js';
import { WebAuthnCeremonyService } from '../service/ceremony-service.js';

/** The assertion of `{ kind: 'webauthn', challengeId, response }`, or null. */
function passkeyCredentials(c: Credentials): { challengeId: string; assertion: NonNullable<ReturnType<typeof assertionJson>> } | null {
  if (!isPlainObject(c) || c.kind !== 'webauthn' || typeof c.challengeId !== 'string') return null;
  const assertion = assertionJson(c.response);
  return assertion ? { challengeId: c.challengeId, assertion } : null;
}

/**
 * Passkey login: `{ kind: 'webauthn', challengeId, response }` with a login challenge from `PasskeyService.challenge`
 * and the browser's AuthenticationResponseJSON for a discoverable credential. Method 'webauthn'; assurance 'aal2' when
 * the authenticator verified the user, else 'aal1'. Every failure is the same answer.
 */
@Injectable(AuthenticationStrategy)
export class PasskeyStrategy extends AuthenticationStrategy {
  readonly name: string = 'passkey';
  readonly kinds: readonly string[] = ['webauthn'];
  readonly interactive = true;

  @Autoinject(WebAuthnCeremonyService)
  protected Ceremonies: WebAuthnCeremonyService;

  /** The credential id is the account: a guess at someone's passkey counts against it, as a password does against its login. */
  throttleKeys(c: Credentials, _ctx: AuthnContext): readonly ThrottleKey[] {
    const p = passkeyCredentials(c);
    return p ? [{ kind: 'account', value: `webauthn:${p.assertion.id}` }] : [];
  }

  async verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome> {
    const p = passkeyCredentials(c);
    const verified = p && (await this.Ceremonies.verifyAssertion('login', p.challengeId, p.assertion, ctx.now));
    if (!verified) return { ok: false, reason: 'invalid_credentials' };
    return { ok: true, identity: verified.identity, method: 'webauthn', ...(verified.userVerified ? { assurance: 'aal2', mfaAt: ctx.now } : { assurance: 'aal1' }) };
  }
}
