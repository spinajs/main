import { RecoveryCodeStore, principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

export class MemoryRecoveryCodeStore extends RecoveryCodeStore {
  /** identity -> code hash -> used */
  private readonly codes = new Map<string, Map<string, boolean>>();

  async remove(id: IdentityRef): Promise<void> {
    this.codes.delete(principalKey(id));
  }

  /** The stored hashes, for storage checks in tests. */
  hashes(id: IdentityRef): readonly string[] {
    return [...(this.codes.get(principalKey(id))?.keys() ?? [])];
  }

  protected async replace(id: IdentityRef, hashes: readonly string[]): Promise<void> {
    this.codes.set(principalKey(id), new Map(hashes.map((h) => [h, false])));
  }

  protected async spend(id: IdentityRef, hash: string): Promise<boolean> {
    const set = this.codes.get(principalKey(id));
    if (set?.get(hash) !== false) {
      return false;
    }
    set.set(hash, true);
    return true;
  }
}
