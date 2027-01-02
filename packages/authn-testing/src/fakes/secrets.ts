import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from '@spinajs/util/crypto';
import { SecretStore, sameRef } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

export interface SecretRow {
  readonly identity: IdentityRef;
  readonly purpose: string;
  readonly hash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly usedAt: Date | null;
}

const holds = (r: SecretRow, identity: IdentityRef, purpose: string) => sameRef(r.identity, identity) && r.purpose === purpose;

export class MemorySecretStore extends SecretStore {
  private all: SecretRow[] = [];

  async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    const raw = value ?? randomBytes(32).toString('base64url');
    const now = Date.now();
    this.all = this.all.filter((r) => !holds(r, identity, purpose));
    this.all.push({ identity, purpose, hash: sha256(raw), createdAt: new Date(now), expiresAt: new Date(now + ttlSeconds * 1000), usedAt: null });
    return raw;
  }

  async redeem(identity: IdentityRef, purpose: string, raw: string): Promise<boolean> {
    const given = Buffer.from(sha256(raw));
    const now = Date.now();
    let hit = -1;
    this.all.forEach((r, i) => {
      const stored = Buffer.from(r.hash);
      const equal = stored.length === given.length && timingSafeEqual(stored, given);
      if (equal && hit < 0 && holds(r, identity, purpose) && r.usedAt === null && now < r.expiresAt.getTime()) {
        hit = i;
      }
    });
    if (hit < 0) {
      return false;
    }
    this.all[hit] = { ...this.all[hit], usedAt: new Date(now) };
    return true;
  }

  rows(): readonly SecretRow[] {
    return [...this.all];
  }

  seedHash(identity: IdentityRef, purpose: string, hashHex: string, expiresAt: Date, createdAt: Date): void {
    this.all = this.all.filter((r) => !holds(r, identity, purpose));
    this.all.push({ identity, purpose, hash: hashHex, expiresAt, createdAt, usedAt: null });
  }
}
