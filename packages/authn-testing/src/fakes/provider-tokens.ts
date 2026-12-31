import { ProviderTokenStore } from '@spinajs/authn/contracts';
import type { IdentityRef, ProviderTokenRecord, ProviderTokenWrite } from '@spinajs/authn/contracts';

const keyOf = (identity: IdentityRef, provider: string): string => `${identity.type}:${identity.id}|${provider}`;

export class MemoryProviderTokenStore extends ProviderTokenStore {
  public now: () => Date = () => new Date();
  private readonly all = new Map<string, ProviderTokenRecord>();
  // One store-wide counter, so a row created after a remove never gets a version its predecessor had.
  private lastVersion = 0;

  get rows(): ReadonlyMap<string, ProviderTokenRecord> {
    return new Map(this.all);
  }

  async save(r: ProviderTokenWrite): Promise<ProviderTokenRecord> {
    return this.put(r);
  }

  async saveIf(r: ProviderTokenWrite, version: number): Promise<ProviderTokenRecord | null> {
    const prev = this.all.get(keyOf(r.identity, r.provider));
    if (!prev || prev.version !== version) return null;
    return this.put(r);
  }

  async get(identity: IdentityRef, provider: string): Promise<ProviderTokenRecord | null> {
    return this.all.get(keyOf(identity, provider)) ?? null;
  }

  async remove(identity: IdentityRef, provider?: string): Promise<number> {
    let n = 0;
    for (const [k, r] of this.all) {
      if (r.identity.type === identity.type && r.identity.id === identity.id && (provider === undefined || r.provider === provider)) {
        this.all.delete(k);
        n++;
      }
    }
    return n;
  }

  async markRevoked(identity: IdentityRef, provider: string, reason: string, version: number): Promise<boolean> {
    const prev = this.all.get(keyOf(identity, provider));
    if (!prev || prev.version !== version) return false;
    this.all.set(keyOf(identity, provider), Object.freeze({ ...prev, accessToken: null, accessTokenExpiresAt: null, refreshToken: null, revokedAt: this.now(), revokedReason: reason, updatedAt: this.now(), version: ++this.lastVersion }));
    return true;
  }

  async dropAccessToken(identity: IdentityRef, provider: string, version: number): Promise<boolean> {
    const prev = this.all.get(keyOf(identity, provider));
    if (!prev || prev.version !== version) return false;
    this.all.set(keyOf(identity, provider), Object.freeze({ ...prev, accessToken: null, accessTokenExpiresAt: null, updatedAt: this.now(), version: ++this.lastVersion }));
    return true;
  }

  private put(r: ProviderTokenWrite): ProviderTokenRecord {
    const row: ProviderTokenRecord = Object.freeze({ ...r, scopes: Object.freeze([...r.scopes]), revokedAt: null, revokedReason: null, updatedAt: this.now(), version: ++this.lastVersion });
    this.all.set(keyOf(r.identity, r.provider), row);
    return row;
  }
}
