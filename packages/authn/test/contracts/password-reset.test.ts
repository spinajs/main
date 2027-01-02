import { expect } from 'chai';
import 'mocha';

import { Service } from '@spinajs/di';
import { PasswordResetService } from '../../src/contracts/password-reset.js';
import type { InviteLink, PasswordResetResult } from '../../src/contracts/password-reset.js';
import type { AuthnContext, IdentityRef } from '../../src/contracts/credentials.js';
import type { MailRequestResult } from '../../src/contracts/mail-request.js';
import type { PasswordRefusal } from '../../src/contracts/password.js';
import type { PrincipalRef } from '../../src/contracts/principal.js';
import * as index from '../../src/contracts/index.js';
import { classMembers, docOf, same, shapeOf } from './source-shape.js';

const alice: IdentityRef = { type: 'user', id: 'alice' };
const bob: IdentityRef = { type: 'user', id: 'bob' };
const ctx: AuthnContext = { now: new Date(0), ip: '10.0.0.1', purpose: 'request' };

// Enough of a service to show the contract can be implemented as its docs describe it.
class MemoryResets extends PasswordResetService {
  readonly secrets = new Map<string, { purpose: 'reset' | 'invite'; raw: string }>();
  readonly invitePending = new Set<string>();
  readonly mails: string[] = [];

  async requestReset(login: string): Promise<MailRequestResult> {
    if (login === 'alice') this.mails.push(login);
    return { status: 'accepted' };
  }
  async redeemReset(login: string, secret: string, newPassword: string): Promise<PasswordResetResult> {
    if (newPassword.length < 8) return { status: 'rejected', violations: ['too_short'] };
    const s = this.secrets.get(login);
    if (!s || s.raw !== secret || (s.purpose === 'invite' && !this.invitePending.has(login))) return { status: 'invalid' };
    this.secrets.delete(login);
    return { status: 'reset', purpose: s.purpose };
  }
  async invite(id: IdentityRef): Promise<void> {
    this.secrets.set(id.id, { purpose: 'invite', raw: 'i-secret' });
  }
  async inviteLink(id: IdentityRef): Promise<InviteLink> {
    await this.invite(id);
    return { url: 'https://app.test/reset?token=i-secret', expiresAt: new Date(1), mailed: false };
  }
  async notifyAccountExists(id: IdentityRef): Promise<void> {
    this.mails.push(id.id);
  }
}

describe('password reset service contract', () => {
  it('is an abstract Service, exported from the contracts index', () => {
    expect(index.PasswordResetService).to.eq(PasswordResetService);
    expect(Object.getPrototypeOf(PasswordResetService)).to.eq(Service);
  });

  it('a reset request answers alike for known and unknown logins and a redeem is single use', async () => {
    const p = new MemoryResets();
    expect(await p.requestReset('alice')).to.deep.eq(await p.requestReset('nobody'));
    p.secrets.set('alice', { purpose: 'reset', raw: 'r-secret' });
    expect(await p.redeemReset('alice', 'r-secret', 'short')).to.deep.eq({ status: 'rejected', violations: ['too_short'] });
    expect(await p.redeemReset('alice', 'r-secret', 'brand new pass')).to.deep.eq({ status: 'reset', purpose: 'reset' });
    expect(await p.redeemReset('alice', 'r-secret', 'brand new pass')).to.deep.eq({ status: 'invalid' });
    expect(await p.redeemReset('nobody', 'r-secret', 'brand new pass')).to.deep.eq({ status: 'invalid' });
  });

  it('an invite redeems only while the invite is pending', async () => {
    const p = new MemoryResets();
    await p.invite(bob);
    expect(await p.redeemReset('bob', 'i-secret', 'brand new pass')).to.deep.eq({ status: 'invalid' });
    p.invitePending.add('bob');
    expect(await p.redeemReset('bob', 'i-secret', 'brand new pass')).to.deep.eq({ status: 'reset', purpose: 'invite' });
  });

  it('password-reset.ts holds PasswordResetService with its five required methods', () => {
    expect(shapeOf(classMembers('password-reset.ts'))).to.deep.eq({
      PasswordResetService: {
        base: 'Service',
        members: [
          { name: 'requestReset', modifiers: ['abstract'], optional: false, params: ['login', 'ctx'] },
          { name: 'redeemReset', modifiers: ['abstract'], optional: false, params: ['login', 'secret', 'newPassword', 'ctx'] },
          { name: 'invite', modifiers: ['abstract'], optional: false, params: ['id', 'ctx', 'opts'] },
          { name: 'inviteLink', modifiers: ['abstract'], optional: false, params: ['id', 'ctx', 'opts'] },
          { name: 'notifyAccountExists', modifiers: ['abstract'], optional: false, params: ['id', 'ctx'] },
        ],
      },
    });
  });

  it('docs carry the rules a reader needs', () => {
    const c = classMembers('password-reset.ts').PasswordResetService;
    const request = docOf(c.members, 'requestReset');
    for (const s of ['POST /auth/password/reset-request', "Counts the attempt in the 'reset' flow (IP and account keys) before anything else", 'same result whether or not the account exists', 'Returns no secret']) expect(request).to.contain(s);
    const redeem = docOf(c.members, 'redeemReset');
    for (const s of ['POST /auth/password/reset', "Counts the attempt against the 'reset' flow's IP key only", 'then checks the policy, then the secret', 'Single use', "'invite' while the identity has a pending", 'authn.local.reset.revokeTokens', 'does not use up the secret', 'same time for an unknown login']) expect(redeem).to.contain(s);
    expect(docOf(c.members, 'invite')).to.contain('returns no secret');
    for (const s of ['once', 'voids every earlier invite secret']) expect(docOf(c.members, 'inviteLink')).to.contain(s);
  });

  describe('types', () => {
    it('the results are exported from the contracts index and have the planned shapes', () => {
      same<index.PasswordResetResult, PasswordResetResult>(true);
      same<index.MailRequestResult, MailRequestResult>(true);
      same<index.InviteLink, InviteLink>(true);
      same<PasswordResetResult, { readonly status: 'reset'; readonly purpose: 'reset' | 'invite' } | PasswordRefusal>(true);
      same<MailRequestResult, { readonly status: 'accepted' } | { readonly status: 'throttled'; readonly retryAfterSeconds: number }>(true);
      same<InviteLink, { readonly url: string; readonly expiresAt: Date; readonly mailed: boolean }>(true);
    });

    it('members have the planned types', () => {
      type Actor = { readonly actor?: PrincipalRef };
      same<Parameters<PasswordResetService['requestReset']>, [string, AuthnContext]>(true);
      same<Parameters<PasswordResetService['redeemReset']>, [string, string, string, AuthnContext]>(true);
      same<Parameters<PasswordResetService['invite']>, [IdentityRef, AuthnContext, Actor?]>(true);
      same<Parameters<PasswordResetService['inviteLink']>, [IdentityRef, AuthnContext, { readonly actor?: PrincipalRef; readonly mail?: boolean }?]>(true);
      same<Parameters<PasswordResetService['notifyAccountExists']>, [IdentityRef, AuthnContext]>(true);
      same<ReturnType<PasswordResetService['requestReset']>, Promise<MailRequestResult>>(true);
      same<ReturnType<PasswordResetService['redeemReset']>, Promise<PasswordResetResult>>(true);
      same<ReturnType<PasswordResetService['invite']>, Promise<void>>(true);
      same<ReturnType<PasswordResetService['inviteLink']>, Promise<InviteLink>>(true);
      same<ReturnType<PasswordResetService['notifyAccountExists']>, Promise<void>>(true);
    });

    it('results narrow on status and carry no reason or secret', async () => {
      const p: PasswordResetService = new MemoryResets();
      const r = await p.redeemReset('alice', 'x', 'brand new pass', ctx);
      // @ts-expect-error violations exist only on a rejection
      const early = r.violations;
      expect(r.status).to.eq('invalid');
      if (r.status === 'invalid') {
        // @ts-expect-error an invalid answer has no reason a route could leak
        void r.reason;
      }
      const q = await p.requestReset('alice', ctx);
      if (q.status === 'accepted') {
        // @ts-expect-error the request returns no secret
        void q.secret;
      }
      void early;
    });

    it('wrong shapes do not compile', () => {
      const p: PasswordResetService = new MemoryResets();
      // @ts-expect-error abstract
      const a = () => void new PasswordResetService();
      // @ts-expect-error requestReset takes the login string, not an identity
      const b = () => p.requestReset(alice, ctx);
      expect([a, b]).to.have.length(2);
    });
  });
});
