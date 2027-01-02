import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { ActionRefused } from '@spinajs/hooks';
import { ScriptedActionHook } from '@spinajs/authn-testing';
import type { IdentityRef, InviteLink, PrincipalRef } from '@spinajs/authn/contracts';
import { disposeTestApps } from '@spinajs/testing';

import type { PasswordMail } from '../src/mailer.js';
import { InlineAuthnMailDispatcher } from '../src/mail/inline.js';
import { RESET_URL, RecordingDispatcher, RecordingMailer, ctx, setup } from './mail/support.js';
import type { LocalAppOptions } from './support/local-app.js';

const DAVE = 'dave@example.com';
const NEW = 'New-Password-2';
const ADMIN: PrincipalRef = { type: 'user', id: 'admin-1' };

async function invited(over: LocalAppOptions = {}) {
  const hook = new ScriptedActionHook();
  const x = await setup({ hook, ...over }, (deliver) => new RecordingDispatcher(new InlineAuthnMailDispatcher(deliver, { warn: () => undefined })));
  const dave: IdentityRef = x.identities.add({ login: DAVE, email: DAVE, name: 'Dave', status: { active: false, invitePending: true } });
  return { ...x, hook, dave };
}

const secretOf = (link: InviteLink): string => new URL(link.url).searchParams.get('token')!;

const failure = (p: Promise<unknown>): Promise<Error> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: Error) => e,
  );

describe('LocalPasswordService.inviteLink', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('answers a link that redeems as an invite, with its expiry, and mails nothing unasked', async () => {
    const x = await invited();
    const before = Date.now();
    const link = await x.service.inviteLink(x.dave, ctx(), { actor: ADMIN });
    const after = Date.now();

    const url = new URL(link.url);
    expect(`${url.origin}${url.pathname}`).to.equal(RESET_URL);
    expect([...url.searchParams.keys()]).to.deep.equal(['token', 'email']);
    expect(url.searchParams.get('email')).to.equal(DAVE);
    expect(link.expiresAt.getTime()).to.be.within(before + 900_000, after + 900_000);
    expect(link.mailed).to.equal(false);

    await x.service.drain();
    expect(x.mailer.mails).to.have.length(0);
    expect(await x.service.redeemReset(DAVE, secretOf(link), NEW, ctx())).to.deep.equal({ status: 'reset', purpose: 'invite' });
  });

  it('with mail, sends the same link and secret at once, past the dispatcher', async () => {
    const x = await invited();
    const link = await x.service.inviteLink(x.dave, ctx(), { mail: true });

    expect(link.mailed).to.equal(true);
    expect(x.mailer.mails).to.have.length(1);
    expect(x.mailer.mails[0]).to.include({ purpose: 'invite', link: link.url, secret: secretOf(link), ttlSeconds: 900 });
    expect(x.mailer.mails[0].to).to.deep.equal({ email: DAVE, name: 'Dave' });
    expect(x.dispatcher!.requests).to.have.length(0);
    expect((await x.service.redeemReset(DAVE, secretOf(link), NEW, ctx())).status).to.equal('reset');
  });

  it('without a mailer still answers the link, not mailed', async () => {
    const x = await invited({ mailer: null });
    const link = await x.service.inviteLink(x.dave, ctx(), { mail: true });
    expect(link.mailed).to.equal(false);
    expect(x.warnings.join('\n')).to.contain('No PasswordMailer is registered');
    expect((await x.service.redeemReset(DAVE, secretOf(link), NEW, ctx())).status).to.equal('reset');
  });

  it('a mail that fails leaves the link usable and logs only the error name', async () => {
    class LeakingMailer extends RecordingMailer {
      public async send(mail: PasswordMail): Promise<void> {
        throw new Error(`550 rejected ${mail.link}`);
      }
    }
    const x = await invited({ mailer: new LeakingMailer() });
    const link = await x.service.inviteLink(x.dave, ctx(), { mail: true });
    expect(link.mailed).to.equal(false);
    expect(x.warnings).to.have.length(1);
    expect(x.warnings[0]).to.contain('"errorName":"Error"').and.to.not.contain(secretOf(link));
    expect((await x.service.redeemReset(DAVE, secretOf(link), NEW, ctx())).status).to.equal('reset');
  });

  it('a second link voids the first', async () => {
    const x = await invited();
    const first = await x.service.inviteLink(x.dave, ctx());
    const second = await x.service.inviteLink(x.dave, ctx());
    expect(await x.service.redeemReset(DAVE, secretOf(first), NEW, ctx())).to.deep.equal({ status: 'invalid' });
    expect((await x.service.redeemReset(DAVE, secretOf(second), NEW, ctx())).status).to.equal('reset');
  });

  it('a mailed invitation that is delivered later voids the link', async () => {
    const x = await invited();
    const requestedAt = new Date();
    const link = await x.service.inviteLink(x.dave, ctx());
    await x.service.deliver({ identity: x.dave, purpose: 'invite', ttlSeconds: 900, requestedAt });
    expect(await x.service.redeemReset(DAVE, secretOf(link), NEW, ctx())).to.deep.equal({ status: 'invalid' });
  });

  for (const [label, status] of [
    ['active', { active: true }],
    ['inactive without an invite', { active: false }],
    ['banned', { active: false, invitePending: true, banned: true }],
    ['deleted', { active: false, invitePending: true, deleted: true }],
  ] as const) {
    it(`refuses an identity that is ${label}, with one answer for all, and issues nothing`, async () => {
      const x = await invited();
      x.identities.setStatus(x.dave, { invitePending: false, ...status });
      const err = await failure(x.service.inviteLink(x.dave, ctx(), { actor: ADMIN }));
      expect(err).to.be.instanceOf(InvalidArgument);
      expect(err.message).to.equal('The account does not wait for an invitation');
      expect(x.secrets.rows()).to.have.length(0);
      expect(x.hook.callsOf('authn.password.invite')).to.have.length(0);
      const [e] = x.events.ofType('password.reset.request');
      expect(e).to.deep.include({ outcome: 'failure', reason: 'status', identity: x.dave, actor: ADMIN, data: { purpose: 'invite', via: 'link' } });
    });
  }

  for (const resetUrl of ['', '/password-reset']) {
    it(`throws naming authn.local.reset.url when it is '${resetUrl}', and keeps the link issued before`, async () => {
      const x = await invited({ local: { reset: { url: resetUrl } } });
      const older = await x.secrets.issue(x.dave, 'invite', 900);
      const err = await failure(x.service.inviteLink(x.dave, ctx()));
      expect(err).to.be.instanceOf(InvalidOperation);
      expect(err.message).to.contain('authn.local.reset.url');
      expect(await x.secrets.redeem(x.dave, 'invite', older)).to.equal(true);
    });
  }

  it('an address that changes meanwhile gets no mail, and the secret is spent', async () => {
    const x = await invited();
    const issue = x.secrets.issue.bind(x.secrets);
    let raw = '';
    x.secrets.issue = async (...args) => {
      raw = await issue(...args);
      x.identities.display = async () => ({ email: 'moved@example.com', name: 'Dave' });
      return raw;
    };
    const err = await failure(x.service.inviteLink(x.dave, ctx(), { mail: true }));
    expect(err).to.be.instanceOf(InvalidOperation);
    expect(err.message).to.not.contain(raw);
    expect(x.mailer.mails).to.have.length(0);
    expect(await x.secrets.redeem(x.dave, 'invite', raw)).to.equal(false);
  });

  it('a hook of authn.password.invite can refuse it, before a secret exists', async () => {
    const x = await invited();
    x.hook.refuse('authn.password.invite', 'not-today');
    expect(await failure(x.service.inviteLink(x.dave, ctx(), { actor: ADMIN }))).to.be.instanceOf(ActionRefused);
    expect(x.secrets.rows()).to.have.length(0);
    expect(x.events.ofType('password.reset.request')[0]).to.deep.include({ outcome: 'failure', reason: 'hook:not-today', actor: ADMIN, data: { purpose: 'invite', via: 'link' } });
  });

  it('SR-09 audits who got a link; the secret reaches no event, log or hook', async () => {
    const x = await invited();
    const link = await x.service.inviteLink(x.dave, ctx(), { actor: ADMIN, mail: true });

    const [e] = x.events.ofType('password.reset.request');
    expect(e).to.deep.include({ outcome: 'success', identity: x.dave, actor: ADMIN, data: { purpose: 'invite', via: 'link', mailed: true } });
    expect(x.hook.callsOf('authn.password.invite').map((c) => c.phase)).to.deep.equal(['before', 'after']);

    const seen = JSON.stringify([x.events.all(), x.warnings, x.hook.calls, x.dispatcher!.requests]);
    const secret = secretOf(link);
    for (const s of [secret, createHash('sha256').update(secret).digest('hex'), RESET_URL]) {
      expect(seen).to.not.contain(s);
    }
  });
});
