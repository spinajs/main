import type { AuthnContext, Credentials, IdentityRef, IdentityStatus, TokenCreateOptions, TokenCreateResult, TokenService } from '@spinajs/authn/contracts';
import type { FakeIdentityStore } from '@spinajs/authn-testing';
import { randomUUID } from 'node:crypto';

import { AccessToken } from '../../src/models/AccessToken.js';
import { TokenProfilePolicy } from '../../src/service/index.js';
import { insertUserRow } from './app.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const NOW = new Date('2026-10-03T10:00:00.000Z');
export const at = (ms: number, from: Date = NOW): Date => new Date(from.getTime() + ms);
export const ctx = (now: Date = new Date(NOW), over: Partial<AuthnContext> = {}): AuthnContext => ({ now, purpose: 'request', ...over });
export const bearer = (token: unknown): Credentials => ({ kind: 'bearer', token });

export type Minted = Extract<TokenCreateResult, { ok: true }>;

/** Allows every owner the profiles in `allowed`, by default none. */
export class AllowedProfiles extends TokenProfilePolicy {
  public allowed: string[] = [];

  public async allowedProfiles(_owner: IdentityRef): Promise<readonly string[]> {
    return [...this.allowed];
  }
}

/** A user in the identity store and in the `users` table. */
export async function addOwner(identities: FakeIdentityStore, status?: Partial<Omit<IdentityStatus, 'exists'>>): Promise<IdentityRef> {
  const ref = identities.add({ login: randomUUID(), ...(status ? { status } : {}) });
  await insertUserRow(ref.id);
  return ref;
}

/** A personal token that ends a day after `c.now`, unless `over` says otherwise. `over` is untyped: some cases pass what a caller must not. */
export async function mint(tokens: TokenService, owner: IdentityRef, over: Record<string, unknown> = {}, c: AuthnContext = ctx()): Promise<Minted> {
  const opts = { name: 'pat', kind: 'pat', expiresAt: at(DAY, c.now), ...over } as unknown as TokenCreateOptions;
  const r = await tokens.create(owner, opts, c);
  if (!r.ok) {
    throw new Error(`not minted: ${JSON.stringify(r)}`);
  }
  return r;
}

export const tokenRow = (uuid: string): Promise<AccessToken> => AccessToken.where('Uuid', uuid).firstOrFail();
