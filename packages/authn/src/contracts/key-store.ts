import type { IdentityRef } from './credentials.js';
import type { KeyRecord } from './keys.js';

/** Where a KeyRegistry keeps its keys: authn_key, through OrmKeyStore of @spinajs/authn-keys. */
export abstract class KeyStore {
  /** 'duplicate' when the kid or the thumbprint is taken, also when another insert won a race. */
  abstract insert(key: KeyRecord): Promise<'inserted' | 'duplicate'>;
  abstract get(kid: string): Promise<KeyRecord | null>;
  abstract listByOwner(owner: IdentityRef): Promise<readonly KeyRecord[]>;
  /** Sets revokedAt unless already set ('already'); 'none' when the key does not exist or belongs to another owner (type and id). */
  abstract revoke(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'>;
  abstract touch(kid: string, at: Date): Promise<void>;

  /** Runs `cb` once what this store wrote in the current async context is committed; a store without transactions runs it at once. */
  async afterCommit(cb: () => void | Promise<void>): Promise<void> {
    await cb();
  }
}
