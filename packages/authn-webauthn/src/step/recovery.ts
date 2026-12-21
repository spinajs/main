import { createHash } from 'node:crypto';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { InvalidArgument } from '@spinajs/exceptions';
import { identityKey } from '@spinajs/authn-orm/identity';

/**
 * Recovery codes of the WebAuthn step, stored as SHA-256 only. `DbWebAuthnRecoveryCodeStore` keeps them in authn-orm's
 * `authn_recovery_code`, one set per identity, which the TOTP step shares: confirming either step replaces the set.
 */
export abstract class WebAuthnRecoveryCodeStore {
  /** Voids the old set; empty or repeated codes throw. */
  abstract replace(id: IdentityRef, rawCodes: readonly string[]): Promise<void>;
  /** Single use: true for exactly one caller. */
  abstract redeem(id: IdentityRef, raw: string): Promise<boolean>;
  abstract remove(id: IdentityRef): Promise<void>;
}

const sha256hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

export class MemoryWebAuthnRecoveryCodeStore extends WebAuthnRecoveryCodeStore {
  /** identity key -> code hash -> used */
  private readonly codes = new Map<string, Map<string, boolean>>();

  async replace(id: IdentityRef, rawCodes: readonly string[]): Promise<void> {
    const hashes = [...rawCodes].map((code) => {
      if (typeof code !== 'string' || code === '') throw new InvalidArgument('MemoryWebAuthnRecoveryCodeStore.replace: an empty code');
      return sha256hex(code);
    });
    if (new Set(hashes).size !== hashes.length) throw new InvalidArgument('MemoryWebAuthnRecoveryCodeStore.replace: the codes repeat');
    this.codes.set(identityKey(id), new Map(hashes.map((h) => [h, false])));
  }

  async redeem(id: IdentityRef, raw: string): Promise<boolean> {
    const set = this.codes.get(identityKey(id));
    if (!set || typeof raw !== 'string' || raw === '') return false;
    const hash = sha256hex(raw);
    if (set.get(hash) !== false) return false;
    set.set(hash, true);
    return true;
  }

  async remove(id: IdentityRef): Promise<void> {
    this.codes.delete(identityKey(id));
  }

  /** The stored hashes, for storage checks in tests. */
  hashes(id: IdentityRef): readonly string[] {
    return [...(this.codes.get(identityKey(id))?.keys() ?? [])];
  }
}

export { newRecoveryCodeSet, normaliseRecoveryCode, showRecoveryCode } from '@spinajs/authn-orm/recovery-codes';
