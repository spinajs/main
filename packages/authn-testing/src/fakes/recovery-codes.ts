import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

const keyOf = (id: IdentityRef) => `${id.type}:${id.id}`;

export class MemoryRecoveryCodeStore extends RecoveryCodeStore {
  /** identity -> code hash -> used */
  private readonly codes = new Map<string, Map<string, boolean>>();

  async remove(id: IdentityRef): Promise<void> {
    this.codes.delete(keyOf(id));
  }

  /** The stored hashes, for storage checks in tests. */
  hashes(id: IdentityRef): readonly string[] {
    return [...(this.codes.get(keyOf(id))?.keys() ?? [])];
  }

  protected async replace(id: IdentityRef, hashes: readonly string[]): Promise<void> {
    this.codes.set(keyOf(id), new Map(hashes.map((h) => [h, false])));
  }

  protected async spend(id: IdentityRef, hash: string): Promise<boolean> {
    const set = this.codes.get(keyOf(id));
    if (set?.get(hash) !== false) {
      return false;
    }
    set.set(hash, true);
    return true;
  }
}
