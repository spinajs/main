import { Autoinject } from '@spinajs/di';
import { NonceStore } from '@spinajs/authn/contracts';
import type { AuthnContext, KeyRecord } from '@spinajs/authn/contracts';
import { InvalidOption } from '@spinajs/exceptions';
import { sha256 } from '@spinajs/util/crypto';
import { KeyStrategy } from './keys.js';

/** A key strategy whose credentials carry a value that is accepted once. */
export abstract class SingleUseKeyStrategy extends KeyStrategy {
  /** Optional for DI only, so that `resolve()` can name the package that is missing. */
  @Autoinject(NonceStore, { optional: true })
  protected Nonces: NonceStore;

  /** Only authn-orm registers a NonceStore, so an app without it fails when the strategy boots, not on the first request. */
  public async resolve(): Promise<void> {
    if (!this.Nonces) {
      throw new InvalidOption(`${this.name} needs a NonceStore: import @spinajs/authn-orm (DbNonceStore) or register your own NonceStore`);
    }
    await super.resolve();
  }

  /**
   * Uses `value` up until `expiresAt`; false when it was used before. Call it once the signature holds. A credential
   * accepted at `ctx.acceptedAt` is only checked again, so nothing is claimed.
   */
  protected async claimOnce(scope: string, key: KeyRecord, value: string, expiresAt: Date, ctx: AuthnContext): Promise<boolean> {
    return !!ctx.acceptedAt || this.Nonces.claim(`${scope}:${sha256(`${key.kid}\n${value}`, 'base64url')}`, expiresAt, ctx.now);
  }
}
