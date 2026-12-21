import { ProviderTokenStore } from '@spinajs/authn/contracts';
import type { IdentityRef, ProviderTokenRecord, ProviderTokenWrite } from '@spinajs/authn/contracts';
import { InvalidArgument } from '@spinajs/exceptions';

const keyOf = (identity: IdentityRef, provider: string): string => `${identity.type}:${identity.id}|${provider}`;

/** A string of 1 to `max` code points, or `InvalidArgument`. */
function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new InvalidArgument(`MemoryProviderTokenStore: ${label} must be a non-empty string`);
  if ([...value].length > max) throw new InvalidArgument(`MemoryProviderTokenStore: ${label} is longer than ${max} characters`);
  return value;
}

function providerName(provider: unknown): string {
  const name = text(provider, 64, 'provider');
  if (name.includes('|')) throw new InvalidArgument('MemoryProviderTokenStore: provider must not contain "|"');
  return name;
}

function checkWrite(r: ProviderTokenWrite): void {
  providerName(r.provider);
  text(r.subject, 255, 'subject');
  for (const [label, token] of [['accessToken', r.accessToken], ['refreshToken', r.refreshToken]] as const) {
    if (token !== null) text(token, Number.MAX_SAFE_INTEGER, label);
  }
  if (!Array.isArray(r.scopes)) throw new InvalidArgument('MemoryProviderTokenStore: scopes must be a list');
  for (const scope of r.scopes) {
    if (/\s/.test(text(scope, Number.MAX_SAFE_INTEGER, 'a scope'))) throw new InvalidArgument('MemoryProviderTokenStore: a scope must not contain white space');
  }
}

/** Holds the input rules of `ProviderTokenRecord` as every store must, so a caller tested against it does not throw later. */
export class MemoryProviderTokenStore extends ProviderTokenStore {
  public now: () => Date = () => new Date();
  private readonly all = new Map<string, ProviderTokenRecord>();
  // One store-wide counter, so a row created after a remove never gets a version its predecessor had.
  private lastVersion = 0;

  get rows(): ReadonlyMap<string, ProviderTokenRecord> {
    return new Map(this.all);
  }

  async save(r: ProviderTokenWrite): Promise<ProviderTokenRecord> {
    checkWrite(r);
    return this.put(r);
  }

  async saveIf(r: ProviderTokenWrite, version: number): Promise<ProviderTokenRecord | null> {
    checkWrite(r);
    const prev = this.all.get(keyOf(r.identity, r.provider));
    if (!prev || prev.version !== version) return null;
    return this.put(r);
  }

  async get(identity: IdentityRef, provider: string): Promise<ProviderTokenRecord | null> {
    return this.all.get(keyOf(identity, providerName(provider))) ?? null;
  }

  async remove(identity: IdentityRef, provider?: string): Promise<number> {
    if (provider !== undefined) providerName(provider);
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
    providerName(provider);
    text(reason, 64, 'reason');
    const prev = this.all.get(keyOf(identity, provider));
    if (!prev || prev.version !== version) return false;
    this.all.set(keyOf(identity, provider), Object.freeze({ ...prev, accessToken: null, accessTokenExpiresAt: null, refreshToken: null, revokedAt: this.now(), revokedReason: reason, updatedAt: this.now(), version: ++this.lastVersion }));
    return true;
  }

  async dropAccessToken(identity: IdentityRef, provider: string, version: number): Promise<boolean> {
    providerName(provider);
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
