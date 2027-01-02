import { sha256, timingSafeEqualDigest } from '@spinajs/util/crypto';
import { PasswordCredentialStore, principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

/** The fakes' hash: 'fake$' + sha256(password). Never used by real lanes. */
export function fakeHash(password: string): string {
  return 'fake$' + sha256(password);
}

export function fakeVerify(hash: string, password: string): boolean {
  return timingSafeEqualDigest(hash, fakeHash(password));
}

export const FAKE_DUMMY_HASH: string = fakeHash('authn-testing dummy');

export class MemoryPasswordCredentialStore extends PasswordCredentialStore {
  readonly writes: { id: IdentityRef; hash: string }[] = [];
  private readonly hashes = new Map<string, string>();

  async get(id: IdentityRef): Promise<string | null> {
    return this.hashes.get(principalKey(id)) ?? null;
  }

  async set(id: IdentityRef, hash: string, expected?: string | null): Promise<boolean> {
    const key = principalKey(id);
    if (expected !== undefined && (this.hashes.get(key) ?? null) !== expected) {
      return false;
    }
    this.hashes.set(key, hash);
    this.writes.push({ id, hash });
    return true;
  }
}
