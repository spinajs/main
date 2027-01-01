import { Autoinject, Injectable } from '@spinajs/di';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { decodeB64url } from '@spinajs/util/crypto';
import { KeyChallengeService } from '../challenge/service.js';
import { KeyStrategy, MAX_CREDENTIAL_LENGTH, failure, keyThrottleKeys, usableKey } from './keys.js';

/**
 * Challenge-response login for CLIs that want a session (design §22.10): `POST /auth/keys/challenge` gives a
 * challenge for a kid, the client signs `spinajs-key-login:<nonce>:<audience>` with that key, and `POST /auth/keys/login` sends
 * `{ keyId, challengeId, signature }`. The signing input names this service (lane notes D6). The challenge is redeemed only after the signature holds, so a wrong signature
 * burns nothing (the throttle counts it).
 */
@Injectable(AuthenticationStrategy)
export class KeyChallengeStrategy extends KeyStrategy {
  readonly name = 'keys-challenge';
  readonly kinds = ['key-challenge'];
  readonly interactive = true;

  @Autoinject(KeyChallengeService)
  protected Challenges: KeyChallengeService;

  public async resolve(): Promise<void> {
    this.Challenges.requireAudience();
    await super.resolve();
  }

  throttleKeys(c: Credentials, ctx: AuthnContext): readonly ThrottleKey[] {
    return keyThrottleKeys(c.kind === 'key-challenge' && typeof c.keyId === 'string' ? c.keyId : null, ctx);
  }

  async verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome> {
    if (c.kind !== 'key-challenge') {
      return failure('unsupported_credentials');
    }
    const { keyId, challengeId, signature } = c as { keyId?: unknown; challengeId?: unknown; signature?: unknown };
    if (typeof keyId !== 'string' || typeof signature !== 'string' || typeof challengeId !== 'string' || keyId.length + challengeId.length + signature.length > MAX_CREDENTIAL_LENGTH) {
      return failure('invalid_credentials');
    }
    const input = this.Challenges.signingInput('login', challengeId);
    const found = await usableKey(this.Registry, keyId, ctx);
    if (!found.key || !input) {
      this.unknownKeyWork((found.key ? found.key.alg : found.alg) ?? 'EdDSA', input ?? Buffer.alloc(0), decodeB64url(signature) ?? Buffer.alloc(0));
      return failure(found.key ? 'invalid_credentials' : found.reason);
    }
    if (!(await this.Challenges.redeem({ purpose: 'login', kid: keyId }, found.key, challengeId, signature))) {
      return failure('invalid_credentials');
    }
    return this.success(found.key, 'key-challenge', ctx);
  }
}
