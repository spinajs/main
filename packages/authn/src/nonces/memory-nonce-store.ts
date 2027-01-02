import { InvalidArgument } from '@spinajs/exceptions';
import { _check_arg, _is_string, _non_empty, isValidDate } from '@spinajs/util';

import { NonceStore } from '../contracts/nonce.js';

const KEY_MAX = 160;
const PURGE_EVERY = 64;

function timeOf(value: Date, label: string): number {
  if (!isValidDate(value)) throw new InvalidArgument(`${label} must be a valid Date`);
  return value.getTime();
}

/** One process only. */
export class MemoryNonceStore extends NonceStore {
  private readonly live = new Map<string, number>();
  private claims = 0;

  public async claim(key: string, expiresAt: Date, now: Date): Promise<boolean> {
    const length = [..._check_arg(_is_string(_non_empty()))(key, 'MemoryNonceStore.claim: key')].length;
    if (length > KEY_MAX) {
      throw new InvalidArgument(`MemoryNonceStore.claim: key is ${length} characters long, at most ${KEY_MAX} are allowed`);
    }
    const expiresMs = timeOf(expiresAt, 'MemoryNonceStore.claim: expiresAt');
    const nowMs = timeOf(now, 'MemoryNonceStore.claim: now');
    if (++this.claims % PURGE_EVERY === 0) {
      for (const [k, until] of this.live) {
        if (until <= nowMs) this.live.delete(k);
      }
    }
    const until = this.live.get(key);
    if (until !== undefined && until > nowMs) return false;
    this.live.set(key, expiresMs);
    return true;
  }
}
