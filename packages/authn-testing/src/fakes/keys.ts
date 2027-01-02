import type { IdentityRef, KeyRecord } from '@spinajs/authn/contracts';
import { KeyStore, sameRef } from '@spinajs/authn/contracts';

const freeze = (k: KeyRecord): KeyRecord => Object.freeze({ ...k, owner: Object.freeze({ ...k.owner }), jwk: Object.freeze({ ...k.jwk }) }) as KeyRecord;

/** In-process authn_key. */
export class MemoryKeyStore extends KeyStore {
  private readonly rows = new Map<string, KeyRecord>();

  async insert(key: KeyRecord): Promise<'inserted' | 'duplicate'> {
    if (this.rows.has(key.kid) || [...this.rows.values()].some((r) => r.thumbprint === key.thumbprint)) {
      return 'duplicate';
    }
    this.rows.set(key.kid, freeze(key));
    return 'inserted';
  }

  async get(kid: string): Promise<KeyRecord | null> {
    return this.rows.get(kid) ?? null;
  }

  async listByOwner(owner: IdentityRef): Promise<readonly KeyRecord[]> {
    return [...this.rows.values()].filter((r) => sameRef(r.owner, owner));
  }

  async revoke(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'> {
    const row = this.rows.get(kid);
    if (!row || !sameRef(row.owner, owner)) {
      return 'none';
    }
    if (row.revokedAt) {
      return 'already';
    }
    this.rows.set(kid, freeze({ ...row, revokedAt: at }));
    return 'revoked';
  }

  async touch(kid: string, at: Date): Promise<void> {
    const row = this.rows.get(kid);
    if (row) {
      this.rows.set(kid, freeze({ ...row, lastUsedAt: at }));
    }
  }
}
