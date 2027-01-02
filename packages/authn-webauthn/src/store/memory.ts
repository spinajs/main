import { PasskeyChallengesFull } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { InvalidArgument } from '@spinajs/exceptions';
import { identityKey } from '@spinajs/authn-orm/identity';
import { isValidDate } from '@spinajs/util';

import { WebAuthnCredentialExists, WebAuthnCredentialStore } from '../contracts.js';
import type { WebAuthnCredential } from '../contracts.js';
import { WebAuthnChallengeStore } from '../challenge.js';
import type { WebAuthnChallenge } from '../challenge.js';
import { checkedChallenge, checkedCounter, checkedCredential, checkedCredentialId } from './checks.js';

const copy = (c: WebAuthnCredential): WebAuthnCredential =>
  Object.freeze({
    ...c,
    identity: Object.freeze({ type: c.identity.type, id: c.identity.id }),
    publicKey: new Uint8Array(c.publicKey),
    ...(c.transports ? { transports: Object.freeze([...c.transports]) } : {}),
    createdAt: new Date(c.createdAt.getTime()),
    ...(c.lastUsedAt ? { lastUsedAt: new Date(c.lastUsedAt.getTime()) } : {}),
  });

/** In-process store for tests and single-process apps; it loses every credential on restart. */
export class MemoryWebAuthnCredentialStore extends WebAuthnCredentialStore {
  private readonly rows = new Map<string, WebAuthnCredential>();

  async add(c: WebAuthnCredential): Promise<void> {
    const row = checkedCredential(c);
    if (this.rows.has(row.credentialId)) throw new WebAuthnCredentialExists('the WebAuthn credential is registered already');
    this.rows.set(row.credentialId, copy(row));
  }

  async get(credentialId: string): Promise<WebAuthnCredential | null> {
    const row = typeof credentialId === 'string' ? this.rows.get(credentialId) : undefined;
    return row ? copy(row) : null;
  }

  async listFor(id: IdentityRef): Promise<readonly WebAuthnCredential[]> {
    const key = identityKey(id);
    return [...this.rows.values()].filter((r) => identityKey(r.identity) === key).map(copy);
  }

  async advance(credentialId: string, expected: number, next: number, at: Date): Promise<boolean> {
    checkedCredentialId(credentialId);
    checkedCounter(expected, 'expected');
    checkedCounter(next, 'next');
    if (!isValidDate(at)) throw new InvalidArgument('MemoryWebAuthnCredentialStore.advance: at must be a valid date');
    const row = this.rows.get(credentialId);
    if (!row || row.counter !== expected) return false;
    this.rows.set(credentialId, Object.freeze({ ...row, counter: next, lastUsedAt: new Date(at.getTime()) }));
    return true;
  }

  async remove(id: IdentityRef, credentialId: string): Promise<boolean> {
    const key = identityKey(id);
    const row = typeof credentialId === 'string' ? this.rows.get(credentialId) : undefined;
    if (!row || identityKey(row.identity) !== key) return false;
    return this.rows.delete(credentialId);
  }
}

/** In-process store for tests and single-process apps. */
export class MemoryWebAuthnChallengeStore extends WebAuthnChallengeStore {
  private readonly rows = new Map<string, WebAuthnChallenge>();

  async put(c: WebAuthnChallenge, maxRows?: number): Promise<void> {
    const row = checkedChallenge(c);
    this.sweep(new Date());
    if (maxRows !== undefined && this.rows.size >= maxRows) throw new PasskeyChallengesFull();
    this.rows.set(row.id, Object.freeze({ ...row, ...(row.identity ? { identity: Object.freeze({ type: row.identity.type, id: row.identity.id }) } : {}), expiresAt: new Date(row.expiresAt.getTime()) }));
  }

  async take(id: string, now: Date): Promise<WebAuthnChallenge | null> {
    if (typeof id !== 'string' || !isValidDate(now)) return null;
    const row = this.rows.get(id);
    if (!row) return null;
    this.rows.delete(id);
    return row.expiresAt.getTime() > now.getTime() ? { ...row, expiresAt: new Date(row.expiresAt.getTime()) } : null;
  }

  private sweep(now: Date): void {
    for (const [id, row] of this.rows) if (row.expiresAt.getTime() <= now.getTime()) this.rows.delete(id);
  }
}
